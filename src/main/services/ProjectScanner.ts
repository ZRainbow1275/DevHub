import * as fs from 'fs/promises'
import * as path from 'path'
import type { Dirent } from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type {
  ProjectScanError,
  ProjectScanMode,
  ProjectScanProgress,
  ProjectScanReport,
  ProjectScanResult,
  ProjectScanSource,
  ProjectScanStatus,
  ProjectType,
} from '@shared/types'
import type { GitInfo, GitCommitSummary, ProjectDependencies, DependencyEntry, LockfileType, ProjectDetailQueryOptions } from '@shared/types-extended'
import { detectProjectTypes, type DetectionResult } from './projectDetectors'
import { PowerShellGateway, getPowerShellGateway } from './runtime/PowerShellGateway'
import { MAX_PROJECT_CONFIG_BYTES } from '../utils/security'

const execFileAsync = promisify(execFile)

// Cache for git info and dependencies
const gitInfoCache = new Map<string, { data: GitInfo | null; timestamp: number }>()
const depCache = new Map<string, { data: ProjectDependencies | null; timestamp: number }>()
const gitInfoRequestRevisions = new Map<string, number>()
const dependencyRequestRevisions = new Map<string, number>()
let nextProjectDetailRequestRevision = 0
const GIT_CACHE_TTL = 10_000   // 10 seconds
const DEP_CACHE_TTL = 30_000   // 30 seconds
const PROJECT_DETAIL_CACHE_LIMIT = 128

function rememberProjectDetail<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > PROJECT_DETAIL_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

export type ScanResult = ProjectScanResult

export interface ProjectAssetScanRequest {
  mode: ProjectScanMode
  scanDrives?: string[]
  scanRoots?: string[]
  manualRoot?: string
  excludePaths?: string[]
  maxDepth?: number
  timeoutMs?: number
  signal?: AbortSignal
  jobId?: string | null
  lastScanAt?: number | null
  onProgress?: (progress: ProjectScanProgress) => void
}

interface ScanRoot {
  path: string
  source: ProjectScanSource
}

interface ScanContext {
  request: Required<Pick<ProjectAssetScanRequest, 'maxDepth' | 'timeoutMs'>> & ProjectAssetScanRequest
  startedAt: number
  progress: ProjectScanProgress
  errors: ProjectScanError[]
  resultsByPath: Map<string, ProjectScanResult>
  visited: Set<string>
  lastProgressEmitAt: number
}

const MAX_SCAN_ERRORS = 50
const MAX_SCAN_DEPTH = 20
const DEFAULT_SCAN_TIMEOUT_MS = 45_000
const MAX_SCAN_TIMEOUT_MS = 120_000

class ScanInterruptedError extends Error {
  constructor(readonly status: Extract<ProjectScanStatus, 'cancelled' | 'timed-out'>) {
    super(status)
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function isDirectory(p: string): Promise<boolean> {
  try {
    const stats = await fs.stat(p)
    return stats.isDirectory()
  } catch {
    return false
  }
}

/**
 * Convert a DetectionResult to a ScanResult bound to a specific directory.
 */
function detectionToScanResult(dirPath: string, detection: DetectionResult): ScanResult {
  const nodeTypes: ProjectType[] = ['npm', 'pnpm', 'yarn']
  return {
    path: dirPath,
    name: detection.name,
    scripts: detection.scripts,
    projectType: detection.projectType,
    projectTypes: [detection.projectType],
    hasPackageJson: nodeTypes.includes(detection.projectType),
    packageManager: nodeTypes.includes(detection.projectType)
      ? detection.projectType as 'npm' | 'pnpm' | 'yarn'
      : null,
    sources: [],
    repositoryRoot: null,
    workspaceRoot: null,
    parentProjectPath: null,
    git: null,
    health: 'healthy',
    healthIssues: [],
  }
}

function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error ?? '')
  const value = error as { message?: unknown; stderr?: unknown; stdout?: unknown }
  return [value.message, value.stderr, value.stdout].filter((entry): entry is string => typeof entry === 'string').join('\n')
}

function isMissingPathError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : ''
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function providerError(code: 'E_GIT_INFO_UNAVAILABLE' | 'E_DEPENDENCIES_UNAVAILABLE'): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

export class ProjectScanner {
  private readonly maxDepth = 4
  private readonly excludeDirs = new Set([
    'node_modules',
    '.git',
    '.vscode',
    '.idea',
    'dist',
    'build',
    'out',
    '.next',
    '.nuxt',
    'coverage',
    '__pycache__',
    '.cache',
    'target',       // Rust/Maven build output
    'vendor',       // Go vendor
    '.venv',        // Python venv
    'venv',
  ])
  private readonly powerShellGateway: PowerShellGateway

  constructor(powerShellGateway: PowerShellGateway = getPowerShellGateway()) {
    this.powerShellGateway = powerShellGateway
  }

  private executePowerShell<T = string>(
    script: string,
    options: {
      label: string
      maxBuffer?: number
      parser?: (stdout: string) => T
      timeoutMs?: number
    }
  ): Promise<T> {
    return this.powerShellGateway.execute(script, {
      encoding: 'utf8',
      executionPolicyBypass: true,
      killOnTimeout: true,
      label: options.label,
      maxBuffer: options.maxBuffer,
      nonInteractive: true,
      parser: options.parser,
      timeoutMs: options.timeoutMs ?? 15000,
      windowsHide: true
    })
  }

  /**
   * Scan the configured local project estate. The traversal remains bounded,
   * continues below workspace roots, preserves source provenance, and returns
   * partial results when cancelled or timed out.
   */
  async scanAssets(request: ProjectAssetScanRequest): Promise<ProjectScanReport> {
    const startedAt = Date.now()
    const maxDepth = Math.max(0, Math.min(MAX_SCAN_DEPTH, request.maxDepth ?? this.maxDepth))
    const timeoutMs = Math.max(0, Math.min(MAX_SCAN_TIMEOUT_MS, request.timeoutMs ?? DEFAULT_SCAN_TIMEOUT_MS))
    const progress: ProjectScanProgress = {
      jobId: request.jobId ?? null,
      status: 'running',
      startedAt,
      updatedAt: startedAt,
      completedAt: null,
      lastScanAt: request.lastScanAt ?? null,
      currentSource: null,
      currentPath: null,
      scannedDirectories: 0,
      discoveredProjects: 0,
      errorCount: 0,
      elapsedMs: 0,
      timeoutMs,
    }
    const context: ScanContext = {
      request: { ...request, maxDepth, timeoutMs },
      startedAt,
      progress,
      errors: [],
      resultsByPath: new Map(),
      visited: new Set(),
      lastProgressEmitAt: 0,
    }

    let status: ProjectScanStatus = 'completed'
    this.emitProgress(context, true)

    try {
      const roots = await this.collectScanRoots(context)
      for (const root of roots) {
        this.assertScanActive(context)
        await this.scanRoot(root, context)
      }
      await this.enrichResults(context)
    } catch (error) {
      if (error instanceof ScanInterruptedError) {
        status = error.status
      } else {
        status = 'failed'
        this.recordError(context, null, null, error)
      }
    }

    const completedAt = Date.now()
    const results = [...context.resultsByPath.values()]
      .sort((left, right) => left.path.localeCompare(right.path, undefined, { sensitivity: 'base' }))
    progress.status = status
    progress.currentPath = null
    progress.currentSource = null
    progress.discoveredProjects = results.length
    progress.errorCount = context.errors.length
    progress.completedAt = completedAt
    progress.updatedAt = completedAt
    progress.elapsedMs = completedAt - startedAt
    progress.lastScanAt = completedAt
    this.emitProgress(context, true)

    return {
      progress: { ...progress },
      results,
      errors: [...context.errors],
    }
  }

  /** Compatibility wrapper for existing callers. */
  async scanDirectory(rootPath: string, depth = 0): Promise<ScanResult[]> {
    if (depth > this.maxDepth) return []
    const report = await this.scanAssets({
      mode: 'directory',
      manualRoot: rootPath,
      maxDepth: this.maxDepth - depth,
    })
    return report.results
  }

  async getAvailableDrives(): Promise<string[]> {
    try {
      // Migrated from deprecated wmic to Get-CimInstance Win32_LogicalDisk
      const psCmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_LogicalDisk | Select-Object -ExpandProperty DeviceID`
      const stdout = await this.executePowerShell(psCmd, {
        label: 'project-scanner:get-available-drives',
        timeoutMs: 1500
      })
      const drives = stdout
        .split('\n')
        .map(line => line.trim())
        .filter(line => /^[A-Z]:$/.test(line))
        .map(line => line.replace(':', ''))
      return drives
    } catch (err) {
      console.error('getAvailableDrives failed:', err instanceof Error ? err.message : err)
      // Fallback: probe common drive letters
      const commonDrives = ['C', 'D', 'E', 'F', 'G']
      const available: string[] = []
      for (const drive of commonDrives) {
        if (await pathExists(`${drive}:\\`)) {
          available.push(drive)
        }
      }
      return available
    }
  }

  async scanCommonLocations(customDrives?: string[]): Promise<ScanResult[]> {
    const report = await this.scanAssets({
      mode: 'common',
      scanDrives: customDrives,
      maxDepth: this.maxDepth,
    })
    return report.results
  }

  async discoverProjectsIntelligently(customDrives?: string[]): Promise<ScanResult[]> {
    const report = await this.scanAssets({
      mode: 'smart',
      scanDrives: customDrives,
      maxDepth: this.maxDepth,
    })
    return report.results
  }

  private async collectScanRoots(context: ScanContext): Promise<ScanRoot[]> {
    const { request } = context
    if (request.mode === 'directory') {
      return request.manualRoot ? [{ path: request.manualRoot, source: 'manual' }] : []
    }

    const roots: ScanRoot[] = []
    for (const scanRoot of request.scanRoots ?? []) {
      roots.push({ path: scanRoot, source: 'configured-root' })
    }
    for (const commonRoot of this.commonLocationRoots(request.scanDrives)) {
      roots.push({ path: commonRoot, source: 'common-location' })
    }

    if (request.mode === 'smart') {
      this.assertScanActive(context)
      for (const recentPath of await this.getVSCodeRecentProjects()) {
        roots.push({ path: recentPath, source: 'vscode-recent' })
      }
      this.assertScanActive(context)
      for (const linkedPath of await this.getPnpmLinkedProjects()) {
        roots.push({ path: linkedPath, source: 'pnpm-link' })
      }
      this.assertScanActive(context)
      for (const linkedPath of await this.getNpmCacheProjects()) {
        roots.push({ path: linkedPath, source: 'npm-link' })
      }
    }

    const seen = new Set<string>()
    return roots.filter((root) => {
      if (!root.path.trim()) return false
      const key = `${root.source}:${this.pathKey(root.path)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  private commonLocationRoots(customDrives?: string[]): string[] {
    const userProfile = process.env.USERPROFILE || ''
    const roots = userProfile
      ? [
          path.join(userProfile, 'Desktop'),
          path.join(userProfile, 'Documents'),
          path.join(userProfile, 'Projects'),
          path.join(userProfile, 'workspace'),
          path.join(userProfile, 'dev'),
          path.join(userProfile, 'code'),
        ]
      : []
    const drives = customDrives === undefined ? ['C', 'D'] : customDrives
    const commonFolders = ['Projects', 'Desktop', 'workspace', 'dev', 'code', 'work']
    for (const drive of drives) {
      if (!/^[A-Za-z]$/.test(drive)) continue
      for (const folder of commonFolders) roots.push(`${drive.toUpperCase()}:\\${folder}`)
    }
    return [...new Map(roots.filter(Boolean).map((root) => [this.pathKey(root), root])).values()]
  }

  private async scanRoot(root: ScanRoot, context: ScanContext): Promise<void> {
    const normalizedRoot = path.normalize(root.path)
    if (!(await pathExists(normalizedRoot)) || !(await isDirectory(normalizedRoot))) {
      if (root.source === 'configured-root' || root.source === 'manual') {
        this.recordError(context, normalizedRoot, root.source, new Error('scan-root-unavailable'))
      }
      return
    }

    const queue: Array<{ directory: string; depth: number }> = [{ directory: normalizedRoot, depth: 0 }]
    while (queue.length > 0) {
      this.assertScanActive(context)
      const current = queue.shift()!
      let canonicalPath: string
      try {
        canonicalPath = await fs.realpath(current.directory)
      } catch (error) {
        this.recordError(context, current.directory, root.source, error)
        continue
      }

      const visitKey = `${root.source}:${this.pathKey(canonicalPath)}`
      if (context.visited.has(visitKey)) continue
      context.visited.add(visitKey)

      context.progress.currentSource = root.source
      context.progress.currentPath = canonicalPath
      context.progress.scannedDirectories += 1
      this.emitProgress(context)

      try {
        const detections = await detectProjectTypes(canonicalPath)
        for (const detection of detections) this.mergeDetection(context, canonicalPath, root.source, detection)
      } catch (error) {
        this.recordError(context, canonicalPath, root.source, error)
      }

      if (current.depth >= context.request.maxDepth) continue

      let entries: Dirent[]
      try {
        entries = await fs.readdir(canonicalPath, { withFileTypes: true })
      } catch (error) {
        this.recordError(context, canonicalPath, root.source, error)
        continue
      }

      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const childPath = path.join(canonicalPath, entry.name)
        if (this.shouldExclude(childPath, entry.name, context.request.excludePaths ?? [])) continue
        queue.push({ directory: childPath, depth: current.depth + 1 })
      }
    }
    this.emitProgress(context, true)
  }

  private mergeDetection(
    context: ScanContext,
    directory: string,
    source: ProjectScanSource,
    detection: DetectionResult,
  ): void {
    const key = this.pathKey(directory)
    const existing = context.resultsByPath.get(key)
    if (!existing) {
      const result = detectionToScanResult(directory, detection)
      result.sources = [source]
      context.resultsByPath.set(key, result)
    } else {
      existing.projectTypes = [...new Set([...(existing.projectTypes ?? [existing.projectType]), detection.projectType])]
      existing.scripts = [...new Set([...existing.scripts, ...detection.scripts])]
      existing.sources = [...new Set([...(existing.sources ?? []), source])]
      existing.hasPackageJson ||= ['npm', 'pnpm', 'yarn'].includes(detection.projectType)
      if (!existing.packageManager && ['npm', 'pnpm', 'yarn'].includes(detection.projectType)) {
        existing.packageManager = detection.projectType as 'npm' | 'pnpm' | 'yarn'
      }
    }
    context.progress.discoveredProjects = context.resultsByPath.size
    this.emitProgress(context)
  }

  private shouldExclude(candidatePath: string, basename: string, userRules: string[]): boolean {
    const lowerName = basename.toLowerCase()
    if (this.excludeDirs.has(lowerName) || lowerName.startsWith('.')) return true

    const candidateKey = this.pathKey(candidatePath)
    return userRules.some((rawRule) => {
      const rule = rawRule.trim()
      if (!rule) return false
      if (path.isAbsolute(rule)) {
        const ruleKey = this.pathKey(rule)
        const relative = path.relative(ruleKey, candidateKey)
        return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
      }
      const escaped = rule.toLowerCase()
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*')
        .replace(/\?/g, '.')
      return new RegExp(`^${escaped}$`, 'i').test(basename)
    })
  }

  private async enrichResults(context: ScanContext): Promise<void> {
    const results = [...context.resultsByPath.values()]
      .sort((left, right) => left.path.length - right.path.length)
    const repositoryCache = new Map<string, { root: string; isWorktree: boolean } | null>()
    const gitCache = new Map<string, ProjectScanResult['git']>()
    const workspaceCache = new Map<string, string | null>()

    for (const result of results) {
      this.assertScanActive(context)
      result.parentProjectPath = this.findParentProjectPath(result.path, results)

      const workspaceKey = this.pathKey(result.path)
      let workspaceRoot = workspaceCache.get(workspaceKey)
      if (workspaceRoot === undefined) {
        workspaceRoot = await this.findWorkspaceRoot(result.path)
        workspaceCache.set(workspaceKey, workspaceRoot)
      }
      result.workspaceRoot = workspaceRoot

      let repository = repositoryCache.get(workspaceKey)
      if (repository === undefined) {
        repository = await this.findRepositoryRoot(result.path)
        repositoryCache.set(workspaceKey, repository)
      }
      result.repositoryRoot = repository?.root ?? null
      if (repository) {
        const repoKey = this.pathKey(repository.root)
        let gitSummary = gitCache.get(repoKey)
        if (gitSummary === undefined) {
          gitSummary = await this.readGitSummary(repository.root, repository.isWorktree)
          gitCache.set(repoKey, gitSummary)
        }
        result.git = gitSummary ?? null
      }

      const issues = new Set(result.healthIssues ?? [])
      if (result.hasPackageJson) {
        const hasLockfile = await this.hasNodeLockfile(result.path)
        if (!hasLockfile) issues.add('missing-lockfile')
      }
      if (repository && !result.git) issues.add('git-metadata-unavailable')
      result.healthIssues = [...issues]
      result.health = issues.size > 0 ? 'attention' : 'healthy'
    }
  }

  private findParentProjectPath(projectPath: string, results: ProjectScanResult[]): string | null {
    let parent: string | null = null
    for (const candidate of results) {
      if (this.pathKey(candidate.path) === this.pathKey(projectPath)) continue
      const relative = path.relative(candidate.path, projectPath)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue
      if (!parent || candidate.path.length > parent.length) parent = candidate.path
    }
    return parent
  }

  private async findRepositoryRoot(startPath: string): Promise<{ root: string; isWorktree: boolean } | null> {
    let current = path.resolve(startPath)
    while (true) {
      try {
        const stats = await fs.stat(path.join(current, '.git'))
        return { root: current, isWorktree: stats.isFile() }
      } catch {
        // Continue towards the volume root.
      }
      const parent = path.dirname(current)
      if (parent === current) return null
      current = parent
    }
  }

  private async findWorkspaceRoot(startPath: string): Promise<string | null> {
    let current = path.resolve(startPath)
    while (true) {
      if (await pathExists(path.join(current, 'pnpm-workspace.yaml'))) return current
      try {
        const packageJson = JSON.parse(await fs.readFile(path.join(current, 'package.json'), 'utf8')) as Record<string, unknown>
        if (Array.isArray(packageJson.workspaces) || (packageJson.workspaces && typeof packageJson.workspaces === 'object')) {
          return current
        }
      } catch {
        // Not a Node workspace root.
      }
      try {
        const cargo = await fs.readFile(path.join(current, 'Cargo.toml'), 'utf8')
        if (/^\s*\[workspace\]\s*$/m.test(cargo)) return current
      } catch {
        // Not a Cargo workspace root.
      }
      const parent = path.dirname(current)
      if (parent === current) return null
      current = parent
    }
  }

  private async readGitSummary(
    repositoryRoot: string,
    isWorktree: boolean,
  ): Promise<NonNullable<ProjectScanResult['git']> | null> {
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['status', '--porcelain=v1', '--branch', '--untracked-files=no'],
        { cwd: repositoryRoot, windowsHide: true, timeout: 3000, maxBuffer: 512 * 1024 },
      )
      const lines = stdout.split(/\r?\n/).filter(Boolean)
      const branchLine = lines[0]?.startsWith('## ') ? lines.shift()! : null
      const branch = branchLine
        ? branchLine.slice(3).split('...')[0].replace(/^No commits yet on /, '').trim() || null
        : null
      return { repositoryRoot, branch, dirtyFiles: lines.length, isWorktree }
    } catch {
      return null
    }
  }

  private async hasNodeLockfile(projectPath: string): Promise<boolean> {
    const checks = await Promise.all([
      pathExists(path.join(projectPath, 'pnpm-lock.yaml')),
      pathExists(path.join(projectPath, 'yarn.lock')),
      pathExists(path.join(projectPath, 'package-lock.json')),
    ])
    return checks.some(Boolean)
  }

  private assertScanActive(context: ScanContext): void {
    if (context.request.signal?.aborted) throw new ScanInterruptedError('cancelled')
    if (Date.now() - context.startedAt >= context.request.timeoutMs) throw new ScanInterruptedError('timed-out')
  }

  private emitProgress(context: ScanContext, force = false): void {
    const now = Date.now()
    if (!force && now - context.lastProgressEmitAt < 50) return
    context.lastProgressEmitAt = now
    context.progress.updatedAt = now
    context.progress.elapsedMs = now - context.startedAt
    context.progress.errorCount = context.errors.length
    try {
      context.request.onProgress?.({ ...context.progress })
    } catch {
      // Progress observers must never terminate a scan.
    }
  }

  private recordError(
    context: ScanContext,
    errorPath: string | null,
    source: ProjectScanSource | null,
    error: unknown,
  ): void {
    if (context.errors.length >= MAX_SCAN_ERRORS) return
    context.errors.push({
      path: errorPath,
      source,
      message: error instanceof Error ? error.message : String(error),
    })
    this.emitProgress(context, true)
  }

  private pathKey(value: string): string {
    return path.normalize(value).replace(/[\\/]+$/, '').toLowerCase()
  }

  private async getVSCodeRecentProjects(): Promise<string[]> {
    const paths: string[] = []
    const userProfile = process.env.USERPROFILE || ''
    const appData = process.env.APPDATA || ''

    const vscodePaths = [
      path.join(appData, 'Code', 'User', 'globalStorage', 'storage.json'),
      path.join(appData, 'Code', 'storage.json'),
      path.join(userProfile, '.vscode-server', 'data', 'User', 'globalStorage', 'storage.json')
    ]

    for (const storagePath of vscodePaths) {
      try {
        if (await pathExists(storagePath)) {
          const content = await fs.readFile(storagePath, 'utf-8')
          const storage = JSON.parse(content)

          if (storage.openedPathsList?.workspaces3) {
            for (const item of storage.openedPathsList.workspaces3) {
              if (typeof item === 'string' && item.startsWith('file://')) {
                const projectPath = decodeURIComponent(item.replace('file:///', '').replace(/\//g, '\\'))
                if (await pathExists(projectPath)) {
                  paths.push(projectPath)
                }
              } else if (item?.folderUri?.startsWith('file://')) {
                const projectPath = decodeURIComponent(item.folderUri.replace('file:///', '').replace(/\//g, '\\'))
                if (await pathExists(projectPath)) {
                  paths.push(projectPath)
                }
              }
            }
          }
        }
      } catch {
        // Ignore parse errors
      }
    }

    return paths
  }

  private async getPnpmLinkedProjects(): Promise<string[]> {
    const paths: string[] = []

    try {
      const { stdout } = await execFileAsync('pnpm', ['store', 'path'], {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 256 * 1024,
      })
      const storePath = stdout.trim()

      if (storePath && await pathExists(storePath)) {
        const linksPath = path.join(storePath, '..', 'links')
        if (await pathExists(linksPath)) {
          const entries = await fs.readdir(linksPath, { withFileTypes: true })
          for (const entry of entries) {
            if (entry.isSymbolicLink()) {
              try {
                const realPath = await fs.realpath(path.join(linksPath, entry.name))
                if (await pathExists(realPath)) {
                  paths.push(realPath)
                }
              } catch {
                // Ignore invalid symlinks
              }
            }
          }
        }
      }
    } catch {
      // pnpm may not be installed
    }

    return paths
  }

  /**
   * Get Git repository info for a project path.
   * Returns null if the path is not a git repository.
   * Results are cached for 10 seconds.
   */
  async getGitInfo(projectPath: string, options: ProjectDetailQueryOptions = {}): Promise<GitInfo | null> {
    const cached = gitInfoCache.get(projectPath)
    if (!options.force && cached && Date.now() - cached.timestamp < GIT_CACHE_TTL) {
      return cached.data
    }
    if (options.force) gitInfoCache.delete(projectPath)
    const requestRevision = ++nextProjectDetailRequestRevision
    gitInfoRequestRevisions.set(projectPath, requestRevision)

    const gitEnv: NodeJS.ProcessEnv = { ...process.env, GIT_NO_LAZY_FETCH: '1' }
    // Keep stderr for real ref diagnostics; leave file trace destinations intact.
    for (const [key, value] of Object.entries(gitEnv)) {
      if (/^GIT_TRACE(?:_REFS|_PERFORMANCE|_SETUP|2|2_EVENT|2_PERF)?$/i.test(key) &&
          /^(?:1|2|true)$/i.test(value ?? '')) gitEnv[key] = '0'
    }
    const git = (...args: string[]) => execFileAsync('git', args, {
      cwd: projectPath,
      windowsHide: true,
      timeout: 5000,
      env: gitEnv,
    })
    const readOptionalRef = async (...args: string[]) => {
      try {
        const { stdout } = await git(...args)
        const ref = stdout.trim()
        if (!ref) throw providerError('E_GIT_INFO_UNAVAILABLE')
        return ref
      } catch (error) {
        // Quiet ref queries exit 1 without output for an absent ref or detached HEAD.
        if (error instanceof Error && 'code' in error && error.code === 1 &&
            'stdout' in error && error.stdout === '' && 'stderr' in error && error.stderr === '') return null
        throw error
      }
    }

    try {
      // Check if it's a git repo
      try {
        await git('rev-parse', '--git-dir')
      } catch (error) {
        if (/not a git repository/i.test(errorText(error))) {
          if (gitInfoRequestRevisions.get(projectPath) === requestRevision) {
            rememberProjectDetail(gitInfoCache, projectPath, { data: null, timestamp: Date.now() })
            gitInfoRequestRevisions.delete(projectPath)
          }
          return null
        }
        throw providerError('E_GIT_INFO_UNAVAILABLE')
      }

      const branchRef = await readOptionalRef('symbolic-ref', '--quiet', '--short', 'HEAD')
      const branch = branchRef ?? 'HEAD'

      // Get uncommitted changes count
      const { stdout: statusOut } = await git('status', '--porcelain')
      const uncommittedCount = statusOut.trim() === '' ? 0 : statusOut.trim().split('\n').length

      // Get recent 10 commits
      const recentCommits: GitCommitSummary[] = []
      let headExists = true
      try {
        const { stdout: logOut } = await git('log', '-10', '--format=%H%x1f%s%x1f%an%x1f%ai%x1e')
        for (const record of logOut.split('\x1e')) {
          const parts = record.replace(/^\r?\n/, '').trimEnd().split('\x1f')
          if (parts.length >= 4) {
            recentCommits.push({
              hash: parts[0].substring(0, 7),
              message: parts[1],
              author: parts[2],
              date: parts[3]
            })
          }
        }
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 128) || branchRef === null) throw error
        // A symbolic HEAD with no resolved commit is a repository with no commits yet.
        if (await readOptionalRef('rev-parse', '--verify', '--quiet', 'HEAD') !== null) throw error
        headExists = false
      }

      const upstream = headExists && branchRef !== null
        ? await readOptionalRef('rev-parse', '--verify', '--quiet', '@{upstream}')
        : null
      let aheadBehind = { ahead: 0, behind: 0 }
      if (upstream !== null) {
        const { stdout } = await git('rev-list', '--count', '--left-right', `${upstream}...HEAD`, '--')
        const counts = /^(\d+)\t(\d+)$/.exec(stdout.trim())
        if (!counts) throw providerError('E_GIT_INFO_UNAVAILABLE')
        const behind = Number(counts[1])
        const ahead = Number(counts[2])
        if (!Number.isSafeInteger(ahead) || !Number.isSafeInteger(behind)) throw providerError('E_GIT_INFO_UNAVAILABLE')
        aheadBehind = { ahead, behind }
      }

      const info: GitInfo = { branch, uncommittedCount, recentCommits, aheadBehind, aheadBehindAvailable: upstream !== null }
      if (gitInfoRequestRevisions.get(projectPath) === requestRevision) {
        rememberProjectDetail(gitInfoCache, projectPath, { data: info, timestamp: Date.now() })
        gitInfoRequestRevisions.delete(projectPath)
      }
      return info
    } catch (error) {
      if (gitInfoRequestRevisions.get(projectPath) === requestRevision) {
        gitInfoCache.delete(projectPath)
        gitInfoRequestRevisions.delete(projectPath)
      }
      if (error instanceof Error && error.message === 'E_GIT_INFO_UNAVAILABLE') throw error
      throw providerError('E_GIT_INFO_UNAVAILABLE')
    }
  }

  /**
   * Parse dependencies from package.json at the given path.
   * Returns null if no package.json exists.
   * Results are cached for 30 seconds.
   */
  async getDependencies(projectPath: string, options: ProjectDetailQueryOptions = {}): Promise<ProjectDependencies | null> {
    const cached = depCache.get(projectPath)
    if (!options.force && cached && Date.now() - cached.timestamp < DEP_CACHE_TTL) {
      return cached.data
    }
    if (options.force) depCache.delete(projectPath)
    const requestRevision = ++nextProjectDetailRequestRevision
    dependencyRequestRevisions.set(projectPath, requestRevision)

    const pkgPath = path.join(projectPath, 'package.json')
    try {
      try {
        await fs.access(pkgPath)
      } catch (error) {
        if (isMissingPathError(error)) {
          try {
            if (!(await fs.stat(projectPath)).isDirectory()) throw new Error('project path is not a directory')
          } catch {
            throw providerError('E_DEPENDENCIES_UNAVAILABLE')
          }
          if (dependencyRequestRevisions.get(projectPath) === requestRevision) {
            rememberProjectDetail(depCache, projectPath, { data: null, timestamp: Date.now() })
            dependencyRequestRevisions.delete(projectPath)
          }
          return null
        }
        throw providerError('E_DEPENDENCIES_UNAVAILABLE')
      }

      if ((await fs.stat(pkgPath)).size > MAX_PROJECT_CONFIG_BYTES) {
        throw providerError('E_DEPENDENCIES_UNAVAILABLE')
      }
      const content = await fs.readFile(pkgPath, 'utf-8')
      const parsed = JSON.parse(content) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw providerError('E_DEPENDENCIES_UNAVAILABLE')
      }
      const pkg = parsed as Record<string, unknown>

      const parseDeps = (raw: unknown): DependencyEntry[] => {
        if (raw === undefined) return []
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          throw providerError('E_DEPENDENCIES_UNAVAILABLE')
        }
        return Object.entries(raw as Record<string, unknown>).map(([name, version]) => {
          if (typeof version !== 'string') throw providerError('E_DEPENDENCIES_UNAVAILABLE')
          return { name, version }
        }).sort((a, b) => a.name.localeCompare(b.name))
      }

      const dependencies = parseDeps(pkg.dependencies)
      const devDependencies = parseDeps(pkg.devDependencies)

      // Detect lockfile type
      let lockfileType: LockfileType = 'none'
      if (await pathExists(path.join(projectPath, 'pnpm-lock.yaml'))) {
        lockfileType = 'pnpm'
      } else if (await pathExists(path.join(projectPath, 'yarn.lock'))) {
        lockfileType = 'yarn'
      } else if (await pathExists(path.join(projectPath, 'package-lock.json'))) {
        lockfileType = 'npm'
      }

      const result: ProjectDependencies = { dependencies, devDependencies, lockfileType }
      if (dependencyRequestRevisions.get(projectPath) === requestRevision) {
        rememberProjectDetail(depCache, projectPath, { data: result, timestamp: Date.now() })
        dependencyRequestRevisions.delete(projectPath)
      }
      return result
    } catch (error) {
      if (dependencyRequestRevisions.get(projectPath) === requestRevision) {
        depCache.delete(projectPath)
        dependencyRequestRevisions.delete(projectPath)
      }
      if (error instanceof Error && error.message === 'E_DEPENDENCIES_UNAVAILABLE') throw error
      throw providerError('E_DEPENDENCIES_UNAVAILABLE')
    }
  }

  private async getNpmCacheProjects(): Promise<string[]> {
    const paths: string[] = []
    const userProfile = process.env.USERPROFILE || ''

    try {
      const { stdout } = await execFileAsync('npm', ['config', 'get', 'prefix'], {
        windowsHide: true,
        timeout: 3000,
        maxBuffer: 256 * 1024,
      })
      const npmPrefix = stdout.trim()

      if (npmPrefix) {
        const globalModules = path.join(npmPrefix, 'node_modules')
        if (await pathExists(globalModules)) {
          const entries = await fs.readdir(globalModules, { withFileTypes: true })
          for (const entry of entries) {
            if (entry.isSymbolicLink()) {
              try {
                const realPath = await fs.realpath(path.join(globalModules, entry.name))
                if (await pathExists(realPath)) {
                  paths.push(realPath)
                }
              } catch {
                // Ignore invalid symlinks
              }
            }
          }
        }
      }

      const npmrcPath = userProfile ? path.join(userProfile, '.npmrc') : ''
      if (npmrcPath && await pathExists(npmrcPath)) {
        const npmrcContent = await fs.readFile(npmrcPath, 'utf-8')
        const lines = npmrcContent.split('\n')
        for (const line of lines) {
          if (line.includes('prefix=') || line.includes('workspaces=')) {
            const match = line.match(/=(.+)/)
            if (match && match[1]) {
              const configPath = match[1].trim()
              if (await pathExists(configPath)) {
                paths.push(configPath)
              }
            }
          }
        }
      }
    } catch {
      // npm may not be installed or config is broken
    }

    return paths
  }
}
