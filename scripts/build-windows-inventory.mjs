import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.platform === 'win32' && process.arch === 'x64') {
  const systemRoot = process.env.SystemRoot
  const framework = systemRoot && isAbsolute(systemRoot)
    ? join(systemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319') : null
  const compiler = framework && join(framework, 'csc.exe')
  const compilerAvailable = compiler && existsSync(compiler)
  if (!compilerAvailable) {
    console.warn('Windows helper compiler unavailable; this package uses the original Electron tray and PowerShell probes.')
  }
  for (const name of ['process-inventory', 'graphics-inputs', 'resident']) {
    const source = fileURLToPath(new URL(`./windows-${name}.cs`, import.meta.url))
    const output = fileURLToPath(new URL(`../out/devhub-${name}-win32-x64.exe`, import.meta.url))
    if (!compilerAvailable) {
      rmSync(output, { force: true })
      continue
    }
    mkdirSync(dirname(output), { recursive: true })
    const references = name === 'resident' ? ['System.Windows.Forms.dll', 'System.Drawing.dll'] : ['System.Management.dll']
    if (name === 'process-inventory') references.push('System.Web.Extensions.dll')
    const result = spawnSync(compiler, [
      '/noconfig', '/nologo', '/optimize+', '/platform:x64', `/out:${output}`,
      ...(name === 'resident' ? ['/target:winexe'] : []),
      ...['System.dll', ...references].map(reference => `/reference:${join(framework, reference)}`), source
    ], { windowsHide: true, stdio: 'inherit', timeout: 30_000 })
    if (result.error) throw result.error
    if (result.status !== 0 || !existsSync(output)) throw new Error(`Windows ${name} helper build failed (${result.status ?? result.signal}).`)
  }
}
