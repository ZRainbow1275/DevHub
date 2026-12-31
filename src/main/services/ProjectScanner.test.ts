import { execFileSync } from 'child_process'
import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectScanner } from './ProjectScanner'
import { buildProjectWatchPaths } from './ProjectWatcher'
import type { ProjectScanProgress } from '@shared/types'

describe('ProjectScanner asset center', () => {
  let scanner: ProjectScanner
  let temporaryRoot: string
  let originalUserProfile: string | undefined
  let originalAppData: string | undefined

  beforeEach(async () => {
    vi.clearAllMocks()
    scanner = new ProjectScanner()
    temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-project-scan-'))
    originalUserProfile = process.env.USERPROFILE
    originalAppData = process.env.APPDATA
    process.env.USERPROFILE = ''
    process.env.APPDATA = ''
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (originalUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = originalUserProfile
    if (originalAppData === undefined) delete process.env.APPDATA
    else process.env.APPDATA = originalAppData
    await fs.rm(temporaryRoot, { recursive: true, force: true })
  })

  async function writeJson(filePath: string, value: unknown): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    await fs.writeFile(filePath, JSON.stringify(value), 'utf8')
  }

  async function createNodeProject(projectPath: string, name: string, workspace = false): Promise<void> {
    await writeJson(path.join(projectPath, 'package.json'), {
      name,
      scripts: { dev: 'vite' },
      ...(workspace ? { workspaces: ['packages/*'] } : {}),
    })
    await fs.writeFile(path.join(projectPath, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8')
  }

  it('returns an empty report for an unavailable manual root', async () => {
    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: path.join(temporaryRoot, 'missing'),
    })

    expect(report.progress.status).toBe('completed')
    expect(report.results).toEqual([])
    expect(report.errors[0]?.message).toBe('scan-root-unavailable')
  })

  it('continues below a detected workspace root and relates nested projects', async () => {
    const child = path.join(temporaryRoot, 'packages', 'child')
    await createNodeProject(temporaryRoot, 'workspace-root', true)
    await createNodeProject(child, 'nested-child')

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      maxDepth: 4,
    })

    expect(report.progress.status).toBe('completed')
    expect(report.results.map((entry) => entry.name)).toEqual(['workspace-root', 'nested-child'])
    const nested = report.results.find((entry) => entry.name === 'nested-child')
    expect(nested?.parentProjectPath).toBe(await fs.realpath(temporaryRoot))
    expect(nested?.workspaceRoot).toBe(await fs.realpath(temporaryRoot))
    expect(nested?.sources).toEqual(['manual'])
  })

  it('merges multiple ecosystems found at the same real path', async () => {
    await createNodeProject(temporaryRoot, 'hybrid')
    await fs.writeFile(path.join(temporaryRoot, 'Cargo.toml'), '[package]\nname = "hybrid-rust"\nversion = "0.1.0"\n', 'utf8')

    const report = await scanner.scanAssets({ mode: 'directory', manualRoot: temporaryRoot, maxDepth: 1 })

    expect(report.results).toHaveLength(1)
    expect(report.results[0].projectTypes).toEqual(expect.arrayContaining(['npm', 'rust']))
    expect(report.results[0].scripts).toEqual(expect.arrayContaining(['dev', 'build', 'test']))
  })

  it('merges duplicate discovery sources while retaining provenance', async () => {
    await createNodeProject(temporaryRoot, 'shared-project')
    vi.spyOn(scanner as unknown as { getVSCodeRecentProjects: () => Promise<string[]> }, 'getVSCodeRecentProjects')
      .mockResolvedValue([temporaryRoot])
    vi.spyOn(scanner as unknown as { getPnpmLinkedProjects: () => Promise<string[]> }, 'getPnpmLinkedProjects')
      .mockResolvedValue([])
    vi.spyOn(scanner as unknown as { getNpmCacheProjects: () => Promise<string[]> }, 'getNpmCacheProjects')
      .mockResolvedValue([])

    const report = await scanner.scanAssets({
      mode: 'smart',
      scanDrives: [],
      scanRoots: [temporaryRoot],
      maxDepth: 1,
    })

    expect(report.results).toHaveLength(1)
    expect(report.results[0].sources).toEqual(['configured-root', 'vscode-recent'])
  })

  it('applies directory-name and wildcard exclusion rules', async () => {
    const included = path.join(temporaryRoot, 'packages', 'kept')
    const ignored = path.join(temporaryRoot, 'scratch-generated', 'hidden')
    await createNodeProject(included, 'kept')
    await createNodeProject(ignored, 'hidden')

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      excludePaths: ['scratch-*'],
      maxDepth: 4,
    })

    expect(report.results.map((entry) => entry.name)).toEqual(['kept'])
  })

  it('respects the configured depth bound', async () => {
    const deepProject = path.join(temporaryRoot, 'one', 'two', 'three')
    await createNodeProject(deepProject, 'too-deep')

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      maxDepth: 2,
    })

    expect(report.results).toEqual([])
    expect(report.progress.scannedDirectories).toBe(3)
  })

  it('returns a cancelled partial report when its AbortSignal is cancelled', async () => {
    await createNodeProject(temporaryRoot, 'cancelled-project')
    const controller = new AbortController()
    const progressEvents: ProjectScanProgress[] = []

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      signal: controller.signal,
      onProgress: (progress) => {
        progressEvents.push(progress)
        if (progress.status === 'running') controller.abort()
      },
    })

    expect(report.progress.status).toBe('cancelled')
    expect(progressEvents.at(-1)?.status).toBe('cancelled')
  })

  it('returns a timed-out partial report instead of running unbounded', async () => {
    await createNodeProject(temporaryRoot, 'timed-project')

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      timeoutMs: 0,
    })

    expect(report.progress.status).toBe('timed-out')
    expect(report.progress.elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('emits current source, directory count, and final progress', async () => {
    await createNodeProject(temporaryRoot, 'progress-project')
    const events: ProjectScanProgress[] = []

    const report = await scanner.scanAssets({
      mode: 'directory',
      manualRoot: temporaryRoot,
      onProgress: (progress) => events.push(progress),
    })

    expect(events[0]).toMatchObject({ status: 'running', scannedDirectories: 0 })
    expect(events.at(-1)).toMatchObject({ status: 'completed', discoveredProjects: 1 })
    expect(report.progress.scannedDirectories).toBeGreaterThan(0)
  })

  it('reports real Git repository and worktree health metadata', async () => {
    await createNodeProject(temporaryRoot, 'git-project')
    execFileSync('git', ['init'], { cwd: temporaryRoot, windowsHide: true, stdio: 'ignore' })

    const report = await scanner.scanAssets({ mode: 'directory', manualRoot: temporaryRoot })

    expect(report.results[0].repositoryRoot).toBe(await fs.realpath(temporaryRoot))
    expect(report.results[0].git).toMatchObject({
      repositoryRoot: await fs.realpath(temporaryRoot),
      isWorktree: false,
    })
    expect(report.results[0].git?.branch).toBeTruthy()
  })

  it('bypasses detail caches and distinguishes absence from provider failures', async () => {
    const dependencyRoot = path.join(temporaryRoot, 'dependencies')
    await createNodeProject(dependencyRoot, 'dependency-detail')
    const firstDependencies = await scanner.getDependencies(dependencyRoot)
    expect(firstDependencies?.dependencies).toEqual([])

    await writeJson(path.join(dependencyRoot, 'package.json'), {
      name: 'dependency-detail',
      dependencies: { react: '19.0.0' },
    })
    expect((await scanner.getDependencies(dependencyRoot))?.dependencies).toEqual([])
    expect((await scanner.getDependencies(dependencyRoot, { force: true }))?.dependencies).toEqual([
      { name: 'react', version: '19.0.0' },
    ])

    await fs.writeFile(path.join(dependencyRoot, 'package.json'), '{broken', 'utf8')
    await expect(scanner.getDependencies(dependencyRoot, { force: true }))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await expect(scanner.getDependencies(dependencyRoot))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await fs.writeFile(path.join(dependencyRoot, 'package.json'), '[]', 'utf8')
    await expect(scanner.getDependencies(dependencyRoot, { force: true }))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await writeJson(path.join(dependencyRoot, 'package.json'), {
      name: 'dependency-detail',
      dependencies: [],
    })
    await expect(scanner.getDependencies(dependencyRoot, { force: true }))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await fs.writeFile(path.join(dependencyRoot, 'package.json'), ' '.repeat(1_048_577), 'utf8')
    await expect(scanner.getDependencies(dependencyRoot, { force: true }))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await fs.rm(path.join(dependencyRoot, 'package.json'))
    await expect(scanner.getDependencies(dependencyRoot, { force: true })).resolves.toBeNull()
    await expect(scanner.getDependencies(dependencyRoot)).resolves.toBeNull()
    const noPackageRoot = path.join(temporaryRoot, 'no-package')
    await fs.mkdir(noPackageRoot)
    await expect(scanner.getDependencies(noPackageRoot, { force: true })).resolves.toBeNull()

    const removedDependencyRoot = path.join(temporaryRoot, 'removed-dependencies')
    await createNodeProject(removedDependencyRoot, 'removed-dependencies')
    await expect(scanner.getDependencies(removedDependencyRoot, { force: true })).resolves.not.toBeNull()
    await fs.rm(removedDependencyRoot, { recursive: true })
    await expect(scanner.getDependencies(removedDependencyRoot, { force: true }))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')
    await expect(scanner.getDependencies(removedDependencyRoot))
      .rejects.toThrow('E_DEPENDENCIES_UNAVAILABLE')

    const gitRoot = path.join(temporaryRoot, 'git-detail')
    await fs.mkdir(gitRoot, { recursive: true })
    execFileSync('git', ['init'], { cwd: gitRoot, windowsHide: true, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'devhub@example.invalid'], { cwd: gitRoot, windowsHide: true })
    execFileSync('git', ['config', 'user.name', 'DevHub | Test'], { cwd: gitRoot, windowsHide: true })
    await fs.writeFile(path.join(gitRoot, 'README.md'), 'detail', 'utf8')
    execFileSync('git', ['add', 'README.md'], { cwd: gitRoot, windowsHide: true })
    execFileSync('git', ['commit', '-m', 'detail | fixture'], { cwd: gitRoot, windowsHide: true, stdio: 'ignore' })
    await expect(scanner.getGitInfo(gitRoot)).resolves.toEqual(expect.objectContaining({
      uncommittedCount: 0,
      recentCommits: [expect.objectContaining({ message: 'detail | fixture', author: 'DevHub | Test' })]
    }))

    await fs.rename(gitRoot, `${gitRoot}-moved`)
    await expect(scanner.getGitInfo(gitRoot, { force: true })).rejects.toThrow('E_GIT_INFO_UNAVAILABLE')
    await expect(scanner.getGitInfo(gitRoot)).rejects.toThrow('E_GIT_INFO_UNAVAILABLE')
    await fs.mkdir(gitRoot)
    await expect(scanner.getGitInfo(gitRoot, { force: true })).resolves.toBeNull()
    await expect(scanner.getGitInfo(gitRoot)).resolves.toBeNull()
    await fs.mkdir(path.join(temporaryRoot, 'not-a-repository'), { recursive: true })
    await expect(scanner.getGitInfo(path.join(temporaryRoot, 'not-a-repository'), { force: true }))
      .resolves.toBeNull()

    const emptyGitRoot = path.join(temporaryRoot, 'empty-git')
    await fs.mkdir(emptyGitRoot)
    execFileSync('git', ['init'], { cwd: emptyGitRoot, windowsHide: true, stdio: 'ignore' })
    await expect(scanner.getGitInfo(emptyGitRoot, { force: true })).resolves.toEqual(expect.objectContaining({
      branch: expect.any(String),
      recentCommits: [],
      aheadBehind: { ahead: 0, behind: 0 },
      aheadBehindAvailable: false,
    }))
  })

  async function createGitComparisonFixture() {
    const gitRoot = path.join(temporaryRoot, 'git-comparison')
    await fs.mkdir(gitRoot)
    const git = (...args: string[]) => execFileSync('git', args, {
      cwd: gitRoot, encoding: 'utf8', timeout: 5000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
    const commit = (message: string) => git(
      '-c', 'user.name=DevHub Test', '-c', 'user.email=devhub@example.invalid', '-c', 'commit.gpgSign=false',
      'commit', '--allow-empty', '-m', message,
    )
    git('init', '--initial-branch=main', '--template=')
    commit('common ancestor')
    return { gitRoot, git, commit }
  }

  it.each(['absent', 'disabled', 'stderr', 'file'] as const)('marks the Git comparison unavailable when there is no usable upstream (%s trace)', async (mode) => {
    const { gitRoot, git } = await createGitComparisonFixture()
    const traceFile = path.join(temporaryRoot, 'git-trace.log')
    vi.stubEnv('GIT_TRACE', { absent: undefined, disabled: '0', stderr: '1', file: traceFile }[mode])
    const read = () => scanner.getGitInfo(gitRoot, { force: true })
    const unavailable = {
      uncommittedCount: 0,
      recentCommits: [expect.objectContaining({ message: 'common ancestor' })],
      aheadBehind: { ahead: 0, behind: 0 },
      aheadBehindAvailable: false,
    }

    expect(git('remote')).toBe('')
    await expect(read()).resolves.toMatchObject({ ...unavailable, branch: 'main' })
    if (mode === 'stderr') {
      vi.stubEnv('GIT_TRACE', '2')
      vi.stubEnv('GIT_TRACE_REFS', 'true')
      vi.stubEnv('GIT_TRACE_PERFORMANCE', '1')
      vi.stubEnv('GIT_TRACE_SETUP', '1')
      vi.stubEnv('GIT_TRACE2', '1')
      vi.stubEnv('GIT_TRACE2_EVENT', '1')
      vi.stubEnv('GIT_TRACE2_PERF', '1')
    }

    git('remote', 'add', 'offline', path.join(temporaryRoot, 'no-remote'))
    git('config', 'branch.main.remote', 'offline')
    git('config', 'branch.main.merge', 'refs/heads/main')
    // Configured tracking branch with no local ref (for example, after pruning).
    await expect(read()).resolves.toMatchObject({ ...unavailable, branch: 'main' })

    git('update-ref', 'refs/remotes/offline/main', 'HEAD')
    git('checkout', '--detach', 'HEAD')
    await expect(read()).resolves.toMatchObject({ ...unavailable, branch: 'HEAD' })
    git('checkout', '--orphan', 'unborn')
    await expect(read()).resolves.toMatchObject({ ...unavailable, branch: 'unborn', recentCommits: [] })
    if (mode === 'file') {
      expect(await fs.readFile(traceFile, 'utf8')).toMatch(/rev-parse --verify --quiet .*@\{upstream\}/)
    }
  })

  it('measures real zero and asymmetric Git comparisons against a local tracking ref', async () => {
    const { gitRoot, git, commit } = await createGitComparisonFixture()
    const read = () => scanner.getGitInfo(gitRoot, { force: true })
    const tracked = 'refs/remotes/offline/main'

    git('remote', 'add', 'offline', path.join(temporaryRoot, 'no-remote'))
    git('update-ref', tracked, 'HEAD')
    git('branch', '--set-upstream-to=offline/main')
    await expect(read()).resolves.toMatchObject({ aheadBehind: { ahead: 0, behind: 0 }, aheadBehindAvailable: true })

    git('checkout', '--detach', 'HEAD')
    commit('upstream only')
    git('update-ref', tracked, 'HEAD')
    git('checkout', 'main')
    commit('local one')
    commit('local two')
    await expect(read()).resolves.toMatchObject({ aheadBehind: { ahead: 2, behind: 1 }, aheadBehindAvailable: true })

    // A broken ref is a provider failure, not an ordinary unavailable comparison.
    await fs.writeFile(path.join(gitRoot, '.git', tracked), 'invalid ref contents\n', 'utf8')
    await expect(read()).rejects.toMatchObject({ code: 'E_GIT_INFO_UNAVAILABLE' })
    vi.stubEnv('GIT_TRACE', '1')
    await expect(read()).rejects.toMatchObject({ code: 'E_GIT_INFO_UNAVAILABLE' })
  })

  it('keeps the legacy scanDirectory depth guard', async () => {
    const results = await scanner.scanDirectory(temporaryRoot, 5)
    expect(results).toEqual([])
  })

  it('watches only configured roots and registered projects, never whole drives', () => {
    expect(buildProjectWatchPaths(
      ['D:\\Desktop\\CREATOR ONE'],
      ['D:\\Desktop\\CREATOR ONE\\devhub', 'D:\\Desktop\\CREATOR ONE']
    )).toEqual([
      'D:\\Desktop\\CREATOR ONE',
      'D:\\Desktop\\CREATOR ONE\\devhub'
    ])
  })
})
