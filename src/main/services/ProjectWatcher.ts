/**
 * ProjectWatcher - File system watcher for automatic project discovery.
 *
 * Watches configured root directories for project marker file changes
 * (creation/change/deletion) and emits events when projects appear, change,
 * or are removed.
 *
 * Uses chokidar for cross-platform file watching with debounce
 * to prevent event flooding.
 */
import { watch, type FSWatcher } from 'chokidar'
import * as path from 'path'
import type { ProjectWatcherEvent } from '@shared/types'
import { detectProjectTypes, PROJECT_MARKER_FILES } from './projectDetectors'

export type WatcherEvent = ProjectWatcherEvent

type WatcherCallback = (events: WatcherEvent[]) => void
const PROJECT_MARKER_FILE_SET = new Set<string>(PROJECT_MARKER_FILES)

export function buildProjectWatchPaths(
  scanRoots: string[],
  projectPaths: string[]
): string[] {
  return [...new Set([
    ...scanRoots,
    ...projectPaths
  ])]
}

const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor', '__pycache__'
])

function shouldIgnoreWatchPath(candidatePath: string, stats?: { isFile(): boolean }): boolean {
  const segments = path.normalize(candidatePath).split(path.sep)
  if (segments.some(segment => IGNORED_DIRECTORY_NAMES.has(segment.toLocaleLowerCase()))) return true
  return Boolean(stats?.isFile() && !PROJECT_MARKER_FILE_SET.has(path.basename(candidatePath)))
}

export class ProjectWatcher {
  private watcher: FSWatcher | null = null
  private watchPaths: string[] = []
  private onChangeCallback: WatcherCallback | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private pendingChanges: Map<string, 'add' | 'unlink'> = new Map()
  private readonly debounceMs: number
  private readonly watchDepth: number
  private _isRunning = false
  private lifecycle = Promise.resolve()

  constructor(options?: { debounceMs?: number; watchDepth?: number }) {
    this.debounceMs = options?.debounceMs ?? 3000
    this.watchDepth = options?.watchDepth ?? 2
  }

  get isRunning(): boolean {
    return this._isRunning
  }

  /**
   * Register callback for project change events.
   */
  onChange(callback: WatcherCallback): void {
    this.onChangeCallback = callback
  }

  /**
   * Clear the change callback.
   */
  clearChangeCallback(): void {
    this.onChangeCallback = null
  }

  /**
   * Start watching the given root directories.
   * Watches for project marker files up to `watchDepth` levels deep.
   */
  start(rootPaths: string[]): Promise<void> {
    return this.enqueueLifecycle(() => this.startNow(rootPaths))
  }

  private async startNow(rootPaths: string[]): Promise<void> {
    await this.stopNow()
    this.watchPaths = [...new Set(rootPaths.filter(p => p && typeof p === 'string').map(p => path.normalize(p)))]
    if (this.watchPaths.length === 0) return

    // Chokidar 4+ no longer expands glob strings. Watch the bounded roots and
    // filter marker events instead, otherwise nested projects are never seen.
    const watcher = watch(this.watchPaths, {
      ignoreInitial: true,
      persistent: true,
      followSymlinks: false,
      depth: this.watchDepth,
      ignored: shouldIgnoreWatchPath,
      usePolling: false,
    })
    this.watcher = watcher

    watcher.on('add', (filePath: string) => {
      this.handleFileEvent(filePath, 'add')
    })

    watcher.on('change', (filePath: string) => {
      this.handleFileEvent(filePath, 'add')
    })

    watcher.on('unlink', (filePath: string) => {
      this.handleFileEvent(filePath, 'unlink')
    })

    watcher.on('error', (error: unknown) => {
      if (this.watcher !== watcher) return
      console.error('ProjectWatcher error:', error instanceof Error ? error.message : error)
      const callback = this.onChangeCallback
      void this.stop().finally(() => callback?.([{
        type: 'error',
        dirPath: '',
        detections: [],
        unavailableReason: 'project-watcher-unavailable',
      }]))
    })

    this._isRunning = true
  }

  /**
   * Stop watching and clean up all resources.
   */
  stop(): Promise<void> {
    return this.enqueueLifecycle(() => this.stopNow())
  }

  private async stopNow(): Promise<void> {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }

    const watcher = this.watcher
    this.watcher = null
    this.pendingChanges.clear()
    this._isRunning = false
    if (watcher) await watcher.close()
  }

  /**
   * Handle a file event, accumulating changes for debounce.
   */
  private handleFileEvent(filePath: string, eventType: 'add' | 'unlink'): void {
    if (!PROJECT_MARKER_FILE_SET.has(path.basename(filePath))) return
    const dirPath = path.dirname(filePath)
    this.pendingChanges.set(dirPath, eventType)

    // Reset debounce timer
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
    }

    this.debounceTimer = setTimeout(() => {
      void this.processPendingChanges()
    }, this.debounceMs)
  }

  /**
   * Process accumulated file changes after debounce period.
   */
  private async processPendingChanges(): Promise<void> {
    const changes = new Map(this.pendingChanges)
    this.pendingChanges.clear()

    const events: WatcherEvent[] = []

    for (const [dirPath, eventType] of changes) {
      try {
        if (eventType === 'add') {
          const detections = await detectProjectTypes(dirPath)
          if (detections.length > 0) {
            events.push({ type: 'added', dirPath, detections })
          }
        } else {
          // For 'unlink', re-detect to see if any project types remain
          const detections = await detectProjectTypes(dirPath)
          events.push({
            type: detections.length > 0 ? 'added' : 'removed',
            dirPath,
            detections
          })
        }
      } catch (error) {
        console.error(`ProjectWatcher: failed to process change at ${dirPath}:`, error)
        events.push({
          type: 'error',
          dirPath,
          detections: [],
          unavailableReason: 'project-config-unavailable',
        })
      }
    }

    if (events.length > 0 && this.onChangeCallback) {
      this.onChangeCallback(events)
    }
  }

  /**
   * Update the watched paths at runtime.
   */
  updatePaths(newPaths: string[]): Promise<void> {
    return this.enqueueLifecycle(async () => {
      if (this._isRunning) await this.startNow(newPaths)
      else this.watchPaths = [...new Set(newPaths.map(p => path.normalize(p)))]
    })
  }

  private enqueueLifecycle(operation: () => Promise<void>): Promise<void> {
    const result = this.lifecycle.then(operation, operation)
    this.lifecycle = result.catch(() => undefined)
    return result
  }
}
