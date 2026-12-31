// Shared type definitions for DevHub
import { closePreferenceSchema, type ClosePreference } from './schemas/window-close'
import { environmentUpdatePreferencesSchema, type EnvironmentUpdatePreferences } from './schemas/environment-update'

// Multi-ecosystem project type detection
export type ProjectType =
  | 'npm'
  | 'pnpm'
  | 'yarn'
  | 'venv'
  | 'conda'
  | 'poetry'
  | 'rust'
  | 'go'
  | 'java-maven'
  | 'java-gradle'
  | 'unknown'

export type ProjectOpenTarget = 'vscode' | 'cursor' | 'explorer' | 'terminal'

export type ProjectScanMode = 'smart' | 'common' | 'directory'
export type ProjectScanSource = 'configured-root' | 'common-location' | 'vscode-recent' | 'pnpm-link' | 'npm-link' | 'manual'
export type ProjectScanStatus = 'idle' | 'running' | 'completed' | 'cancelled' | 'timed-out' | 'failed'

export interface ProjectScanGitSummary {
  repositoryRoot: string
  branch: string | null
  dirtyFiles: number | null
  isWorktree: boolean
}

export interface ProjectScanResult {
  path: string
  name: string
  scripts: string[]
  projectType: ProjectType
  projectTypes?: ProjectType[]
  hasPackageJson: boolean
  packageManager?: 'npm' | 'pnpm' | 'yarn' | null
  sources?: ProjectScanSource[]
  repositoryRoot?: string | null
  workspaceRoot?: string | null
  parentProjectPath?: string | null
  git?: ProjectScanGitSummary | null
  health?: 'healthy' | 'attention'
  healthIssues?: string[]
}

export interface ProjectScanError {
  path: string | null
  source: ProjectScanSource | null
  message: string
}

export interface ProjectScanProgress {
  jobId: string | null
  status: ProjectScanStatus
  startedAt: number | null
  updatedAt: number
  completedAt: number | null
  lastScanAt: number | null
  currentSource: ProjectScanSource | null
  currentPath: string | null
  scannedDirectories: number
  discoveredProjects: number
  errorCount: number
  elapsedMs: number
  timeoutMs: number
}

export interface ProjectScanReport {
  progress: ProjectScanProgress
  results: ProjectScanResult[]
  errors: ProjectScanError[]
}

export interface ProjectScanStartRequest {
  mode: ProjectScanMode
  rootPath?: string
}

export interface ProjectScanStartResponse {
  jobId: string
  startedAt: number
}

export interface Project {
  id: string
  name: string
  path: string
  scripts: string[]
  defaultScript: string
  projectType: ProjectType
  tags: string[]
  group?: string
  status: 'stopped' | 'running' | 'error'
  port?: number
  pid?: number
  createdAt: number
  updatedAt: number
}

export type ProjectWatcherUnavailableReason = 'project-config-unavailable' | 'project-watcher-unavailable'

export interface ProjectWatcherEvent {
  type: 'added' | 'removed' | 'error'
  dirPath: string
  detections: Array<{ projectType: ProjectType; name: string; scripts: string[] }>
  unavailableReason?: ProjectWatcherUnavailableReason
}

export interface ProjectWatcherRuntimeState {
  running: boolean
  idle?: boolean
}

export interface CodingTool {
  id: string
  name: 'codex' | 'claude-code' | 'gemini-cli' | 'cursor' | 'opencode' | 'aider' | 'windsurf' | 'continue-dev' | 'cline' | 'other'
  displayName: string
  processName: string
  completionPatterns: string[]
  status: 'idle' | 'running' | 'completed'
  lastRunAt?: number
  lastCompletedAt?: number
}

export interface LogEntry {
  projectId: string
  timestamp: number
  type: 'stdout' | 'stderr' | 'system'
  message: string
}

export interface AppConfig {
  projects: Project[]
  tools: CodingTool[]
  tags: string[]
  groups: string[]
  settings: AppSettings
}

export type ThemeOption = 'constructivism' | 'modern-light' | 'warm-light' | 'cyberpunk' | 'swiss' | 'dark' | 'light'
export type FontSize = 'small' | 'medium' | 'large'
export type SidebarPosition = 'left' | 'right'
export const LAYOUT_MODE_VALUES = ['auto', 'split', 'stacked'] as const
export type LayoutMode = typeof LAYOUT_MODE_VALUES[number]
export const LAYOUT_MODE_STORAGE_KEY = 'devhub:layout-mode'
export const LAYOUT_MODE_CHANGE_EVENT = 'devhub:layout-mode-change'
export const APP_SETTINGS_CHANGE_EVENT = 'devhub:settings-change'
export type InformationDensity = 'compact' | 'standard' | 'comfortable'
export type RadiusFamily = 'sharp' | 'soft' | 'round'
export type MotionLevel = 'reduced' | 'balanced' | 'expressive'
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export const THEME_DECORATION_KIND_VALUES = [
  'none',
  'soviet-geo',
  'diagonals',
  'paper',
  'scanline',
  'grid',
  'golden',
  'noise',
  'blocks',
  'custom-svg'
] as const
export type ThemeDecorationKind = typeof THEME_DECORATION_KIND_VALUES[number]
export const THEME_DECORATION_POSITION_VALUES = [
  'card-background',
  'detail-panel-background',
  'global-background',
  'statusbar-background',
  'empty-state',
  'header'
] as const
export type ThemeDecorationPosition = typeof THEME_DECORATION_POSITION_VALUES[number]
export type ThemeDecorationBlendMode = 'normal' | 'multiply' | 'overlay' | 'screen'

export interface ThemeDecorationConfig {
  kind: ThemeDecorationKind
  customSvgId?: string
  opacity: number
  positions: ThemeDecorationPosition[]
  blendMode: ThemeDecorationBlendMode
  scale: number
  motionRespect: boolean
}

export interface CustomSvgEntry {
  id: string
  name: string
  sanitizedContent: string
  uploadedAt: number
  size: number
  hash: string
}

export interface ThemeSoundConfig {
  themeId: ThemeOption
  enabled: boolean
  volume: number
  events: {
    hover?: string
    click?: string
    notify?: string
    error?: string
    success?: string
  }
}

export interface AppearanceSettings {
  theme: ThemeOption
  followSystemTheme: boolean
  fontSize: FontSize
  sidebarPosition: SidebarPosition
  compactMode: boolean
  enableAnimations: boolean
  holidayDecorationsEnabled: boolean
  holidayAutoPromptEnabled: boolean
  holidayFocusMode: boolean
  layoutMode: LayoutMode
  informationDensity: InformationDensity
  radiusFamily: RadiusFamily
  motionLevel: MotionLevel
  decoration?: ThemeDecorationConfig
}

export interface ScanSettings {
  scanDrives: string[]
  scanRoots: string[]
  allowedPaths: string[]
  excludePaths: string[]
  checkInterval: number
  maxScanDepth: number
  fileTypeFilters: string[]
  lastScanAt: number | null
}

export const PROCESS_VIEW_VALUES = ['list', 'card', 'tree', 'treemap', 'grouped'] as const
export type ProcessViewPreference = typeof PROCESS_VIEW_VALUES[number]
export const PROCESS_DENSITY_VALUES = ['compact', 'standard', 'comfortable'] as const
export type ProcessDensity = typeof PROCESS_DENSITY_VALUES[number]
export const PROCESS_GROUP_BY_VALUES = ['project', 'type', 'status', 'user', 'none'] as const
export type ProcessGroupBy = typeof PROCESS_GROUP_BY_VALUES[number]
export const PROCESS_DEFAULT_SORT_VALUES = ['name', 'pid', 'cpu', 'memory', 'startTime'] as const
export type ProcessDefaultSort = typeof PROCESS_DEFAULT_SORT_VALUES[number]
export const PROCESS_SORT_DIRECTION_VALUES = ['asc', 'desc'] as const
export type ProcessSortDirection = typeof PROCESS_SORT_DIRECTION_VALUES[number]
export const PROCESS_ZOMBIE_POLICY_VALUES = ['report-only', 'manual', 'auto-safe'] as const
export type ProcessZombiePolicy = typeof PROCESS_ZOMBIE_POLICY_VALUES[number]
export const PROCESS_COLUMN_VALUES = [
  'tag',
  'pid',
  'parent',
  'port',
  'cpu',
  'memory',
  'startTime',
  'threads',
  'handles',
  'priority',
  'user',
  'startTimeReal',
  'disk',
  'network',
  'gpu',
  'history',
] as const
export type ProcessColumn = typeof PROCESS_COLUMN_VALUES[number]

export interface ProcessSettings {
  enabled: boolean
  scanInterval: number
  defaultView: ProcessViewPreference
  density: ProcessDensity
  visibleColumns: ProcessColumn[]
  defaultSort: ProcessDefaultSort
  defaultSortDirection: ProcessSortDirection
  groupBy: ProcessGroupBy
  loadDeepFields: boolean
  showSystemProcesses: boolean
  showProtectedProcesses: boolean
  historyRetentionDays: number
  autoCleanZombies: boolean
  zombiePolicy: ProcessZombiePolicy
  zombieThresholdMinutes: number
  cpuWarningThreshold: number
  memoryWarningThresholdMB: number
  alertDurationSeconds: number
  alertCooldownMinutes: number
  whitelist: string[]
  blacklist: string[]
}

export interface NotificationSettings {
  enabled: boolean
  typeToggles: Record<string, boolean>
  sound: boolean
  persistent: boolean
  quietHoursEnabled: boolean
  quietHoursStart: string  // HH:mm format
  quietHoursEnd: string    // HH:mm format
}

export interface PortPopoutTriggerSettings {
  hover: boolean
  click: boolean
  drag: boolean
  contextMenu: boolean
}

export const PORT_POPOUT_SYNC_DIRECTION_VALUES = ['both', 'main-to-popout', 'popout-to-main', 'isolated'] as const
export type PortPopoutSyncDirection = typeof PORT_POPOUT_SYNC_DIRECTION_VALUES[number]

export interface PortPopoutSyncPolicy {
  selection: boolean
  filters: boolean
  sort: boolean
  search: boolean
  theme: boolean
  density: boolean
  hover: boolean
  scroll: boolean
  direction: PortPopoutSyncDirection
}

export const DEFAULT_PORT_POPOUT_SYNC_POLICY: PortPopoutSyncPolicy = {
  selection: true,
  filters: true,
  sort: true,
  search: true,
  theme: true,
  density: true,
  hover: false,
  scroll: false,
  direction: 'both',
}

export interface PortPopoutSettings {
  triggerEnabled: PortPopoutTriggerSettings
  hoverDelayMs: number
  dragThresholdPx: number
  syncPolicyDefault: PortPopoutSyncPolicy
}

export interface WindowSettings {
  enabled: boolean
  autoGroupStrategy: 'none' | 'by-project' | 'by-type'
  saveLayoutOnExit: boolean
  snapToEdges: boolean
  portPopout: PortPopoutSettings
}

export interface AdvancedSettings {
  autoStartOnBoot: boolean
  minimizeToTray: boolean
  lowMemoryRendering?: boolean
  closePreference: ClosePreference
  dataStoragePath: string
  logLevel: LogLevel
  developerMode: boolean
}

export interface AppSettings {
  appearance: AppearanceSettings
  scan: ScanSettings
  process: ProcessSettings
  notification: NotificationSettings
  window: WindowSettings
  advanced: AdvancedSettings
  environmentUpdates: EnvironmentUpdatePreferences
  firstLaunchDone: boolean
}

export type AppSettingsUpdate = Omit<Partial<AppSettings>, 'advanced'> & {
  advanced?: Partial<AdvancedSettings>
}

// IPC Channel names
export const IPC_CHANNELS = {
  // Project management
  PROJECTS_LIST: 'projects:list',
  PROJECTS_GET: 'projects:get',
  PROJECTS_ADD: 'projects:add',
  PROJECTS_REMOVE: 'projects:remove',
  PROJECTS_UPDATE: 'projects:update',
  PROJECTS_SCAN_START: 'projects:scan-start',
  PROJECTS_SCAN_CANCEL: 'projects:scan-cancel',
  PROJECTS_SCAN_STATUS: 'projects:scan-status',
  PROJECTS_SCAN_PROGRESS: 'projects:scan-progress',
  PROJECTS_SCAN_FINISHED: 'projects:scan-finished',

  // Process management
  PROCESS_START: 'process:start',
  PROCESS_STOP: 'process:stop',
  PROCESS_STATUS: 'process:status',

  // Log events
  LOG_ENTRY: 'log:entry',
  LOG_CLEAR: 'log:clear',

  // Tool monitoring
  TOOL_STATUS: 'tool:status',
  TOOL_COMPLETE: 'tool:complete',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_UPDATE: 'settings:update',

  // Project watcher
  PROJECTS_WATCHER_START: 'projects:watcher-start',
  PROJECTS_WATCHER_STOP: 'projects:watcher-stop',
  PROJECTS_WATCHER_STATUS: 'projects:watcher-status',
  PROJECTS_WATCHER_REVALIDATE: 'projects:watcher-revalidate',
  PROJECTS_WATCHER_DETECTED: 'projects:watcher-detected',

  // Window controls
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_MAXIMIZE: 'window:maximize',
  WINDOW_CLOSE: 'window:close',
  WINDOW_CLOSE_CONFIRM: 'window:close-confirm',
  WINDOW_RESOLVE_CLOSE: 'window:resolve-close',
  WINDOW_SET_CLOSE_PREFERENCE: 'window:set-close-preference',
  WINDOW_TAKE_STARTUP_PROCESS: 'window:take-startup-process',
  WINDOW_CLOSE_RESULT: 'window:close-result',
  WINDOW_WORKBENCH_CHECKOUT: 'window:workbench-checkout',
  WINDOW_HIDE_TO_TRAY: 'window:hide-to-tray',
  WINDOW_FORCE_CLOSE: 'window:force-close'
} as const

// Default coding tools configuration
export const DEFAULT_TOOLS: CodingTool[] = [
  {
    id: 'codex',
    name: 'codex',
    displayName: 'Codex CLI',
    processName: 'codex',
    completionPatterns: ['Done', 'Completed', 'Finished'],
    status: 'idle'
  },
  {
    id: 'claude-code',
    name: 'claude-code',
    displayName: 'Claude Code',
    processName: 'claude',
    completionPatterns: ['Done', 'Complete'],
    status: 'idle'
  },
  {
    id: 'gemini-cli',
    name: 'gemini-cli',
    displayName: 'Gemini CLI',
    processName: 'gemini',
    completionPatterns: ['Done', 'Finished'],
    status: 'idle'
  }
]

// Default settings
export const DEFAULT_SETTINGS: AppSettings = {
  appearance: {
    theme: 'constructivism',
    followSystemTheme: false,
    fontSize: 'medium',
    sidebarPosition: 'left',
    compactMode: false,
    enableAnimations: true,
    holidayDecorationsEnabled: true,
    holidayAutoPromptEnabled: true,
    holidayFocusMode: false,
    layoutMode: 'auto',
    informationDensity: 'standard',
    radiusFamily: 'sharp',
    motionLevel: 'balanced',
    decoration: {
      kind: 'soviet-geo',
      opacity: 0.25,
      positions: ['card-background', 'header'],
      blendMode: 'normal',
      scale: 1,
      motionRespect: true,
    },
  },
  scan: {
    scanDrives: ['C', 'D'],
    scanRoots: [],
    allowedPaths: [],
    excludePaths: [],
    checkInterval: 3000,
    maxScanDepth: 5,
    fileTypeFilters: [],
    lastScanAt: null,
  },
  process: {
    enabled: true,
    scanInterval: 5000,
    defaultView: 'list',
    density: 'standard',
    visibleColumns: [...PROCESS_COLUMN_VALUES],
    defaultSort: 'cpu',
    defaultSortDirection: 'desc',
    groupBy: 'project',
    loadDeepFields: true,
    showSystemProcesses: false,
    showProtectedProcesses: true,
    historyRetentionDays: 7,
    autoCleanZombies: false,
    zombiePolicy: 'manual',
    zombieThresholdMinutes: 30,
    cpuWarningThreshold: 80,
    memoryWarningThresholdMB: 1024,
    alertDurationSeconds: 10,
    alertCooldownMinutes: 15,
    whitelist: [],
    blacklist: [],
  },
  notification: {
    enabled: true,
    typeToggles: {
      'task-complete': true,
      'port-conflict': true,
      'zombie-process': true,
      'high-resource': true,
      'project-error': true,
    },
    sound: true,
    persistent: false,
    quietHoursEnabled: false,
    quietHoursStart: '22:00',
    quietHoursEnd: '08:00',
  },
  window: {
    enabled: true,
    autoGroupStrategy: 'by-project',
    saveLayoutOnExit: false,
    snapToEdges: true,
    portPopout: {
      triggerEnabled: {
        hover: true,
        click: true,
        drag: true,
        contextMenu: true,
      },
      hoverDelayMs: 1000,
      dragThresholdPx: 8,
      syncPolicyDefault: {
        ...DEFAULT_PORT_POPOUT_SYNC_POLICY,
      },
    },
  },
  advanced: {
    autoStartOnBoot: false,
    minimizeToTray: false,
    lowMemoryRendering: false,
    closePreference: 'unset',
    dataStoragePath: '',
    logLevel: 'info',
    developerMode: false,
  },
  firstLaunchDone: false,
  environmentUpdates: { automatic: false, consentedAt: null, lastCheckedAt: null },
}

/**
 * Migrate legacy flat AppSettings to the new nested structure.
 * Returns the migrated settings if old format is detected, otherwise returns the input as-is.
 */
export function migrateSettings(raw: Record<string, unknown>): AppSettings {
  // Detect old flat format: has 'theme' at top level as a string
  if (typeof raw.theme === 'string' && raw.appearance === undefined) {
    const defaults = DEFAULT_SETTINGS
    return {
      appearance: {
        ...defaults.appearance,
        theme: (raw.theme as AppSettings['appearance']['theme']) || defaults.appearance.theme,
      },
      scan: {
        ...defaults.scan,
        scanDrives: Array.isArray(raw.scanDrives) ? raw.scanDrives as string[] : defaults.scan.scanDrives,
        scanRoots: Array.isArray(raw.scanRoots) ? raw.scanRoots as string[] : defaults.scan.scanRoots,
        allowedPaths: Array.isArray(raw.allowedPaths) ? raw.allowedPaths as string[] : defaults.scan.allowedPaths,
        checkInterval: typeof raw.checkInterval === 'number' ? raw.checkInterval : defaults.scan.checkInterval,
      },
      process: { ...defaults.process },
      notification: {
        ...defaults.notification,
        enabled: typeof raw.notificationEnabled === 'boolean' ? raw.notificationEnabled : defaults.notification.enabled,
      },
      window: { ...defaults.window },
      advanced: {
        ...defaults.advanced,
        autoStartOnBoot: typeof raw.autoStartOnBoot === 'boolean' ? raw.autoStartOnBoot : defaults.advanced.autoStartOnBoot,
        minimizeToTray: typeof raw.minimizeToTray === 'boolean' ? raw.minimizeToTray : defaults.advanced.minimizeToTray,
      },
      firstLaunchDone: typeof raw.firstLaunchDone === 'boolean' ? raw.firstLaunchDone : defaults.firstLaunchDone,
      environmentUpdates: { ...defaults.environmentUpdates },
    }
  }
  // Already in new format or close enough — fill in any missing fields with defaults.
  // The double-cast is required because AppSettings lacks an index signature;
  // at runtime AppSettings is a plain object assignable to Record<string, unknown>.
  // The inverse cast is safe because deepMergeSettingsImpl starts from
  // DEFAULT_SETTINGS and only overwrites keys with values from raw (which has
  // already passed the isSettingsObject gate in AppStore.getSettings).
  const defaultsAsRecord = DEFAULT_SETTINGS as unknown as Record<string, unknown>
  const merged = deepMergeSettingsImpl(defaultsAsRecord, raw)
  const migrated = merged as unknown as AppSettings
  const preference = closePreferenceSchema.safeParse(migrated.advanced?.closePreference)
  migrated.advanced = {
    ...(migrated.advanced && typeof migrated.advanced === 'object' ? migrated.advanced : DEFAULT_SETTINGS.advanced),
    closePreference: preference.success ? preference.data : 'unset',
    lowMemoryRendering: migrated.advanced?.lowMemoryRendering === true,
  }
  const updatePreferences = environmentUpdatePreferencesSchema.safeParse(migrated.environmentUpdates)
  migrated.environmentUpdates = updatePreferences.success
    ? { ...updatePreferences.data, automatic: updatePreferences.data.automatic && updatePreferences.data.consentedAt !== null }
    : { ...DEFAULT_SETTINGS.environmentUpdates }
  const rawProcess = raw.process
  if (
    rawProcess
    && typeof rawProcess === 'object'
    && !Array.isArray(rawProcess)
    && !Object.prototype.hasOwnProperty.call(rawProcess, 'zombiePolicy')
    && (rawProcess as Record<string, unknown>).autoCleanZombies === true
  ) {
    migrated.process.zombiePolicy = 'auto-safe'
  }
  return migrated
}

/**
 * Deep merge utility for settings: recursively merges source into target.
 * Arrays are replaced, not merged.
 * Operates on plain objects to avoid TypeScript index signature issues.
 */
function deepMergeSettingsImpl(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target }
  for (const key of Object.keys(source)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
    const sourceVal = source[key]
    const targetVal = target[key]
    if (
      sourceVal !== undefined &&
      sourceVal !== null &&
      typeof sourceVal === 'object' &&
      !Array.isArray(sourceVal) &&
      targetVal !== undefined &&
      targetVal !== null &&
      typeof targetVal === 'object' &&
      !Array.isArray(targetVal)
    ) {
      result[key] = deepMergeSettingsImpl(
        targetVal as Record<string, unknown>,
        sourceVal as Record<string, unknown>
      )
    } else if (sourceVal !== undefined) {
      result[key] = sourceVal
    }
  }
  return result
}

/**
 * Public deep merge wrapper that accepts AppSettings or partial updates.
 * The double-casts through unknown are required because AppSettings lacks
 * an index signature. Runtime safety: both target and source are typed
 * AppSettings / AppSettingsUpdate, so they are guaranteed plain objects
 * without symbol keys or class instances; the merge preserves every key
 * from target, so the returned object retains the AppSettings shape.
 */
export function deepMergeSettings(target: AppSettings, source: AppSettingsUpdate): AppSettings {
  const targetAsRecord = target as unknown as Record<string, unknown>
  const sourceAsRecord = source as unknown as Record<string, unknown>
  const merged = deepMergeSettingsImpl(targetAsRecord, sourceAsRecord)
  return merged as unknown as AppSettings
}

// ============ Project Type Display Info ============

export const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  npm: 'npm',
  pnpm: 'pnpm',
  yarn: 'Yarn',
  venv: 'Python venv',
  conda: 'Conda',
  poetry: 'Poetry',
  rust: 'Rust',
  go: 'Go',
  'java-maven': 'Maven',
  'java-gradle': 'Gradle',
  unknown: 'Unknown'
}

export const PROJECT_TYPE_COLORS: Record<ProjectType, string> = {
  npm: '#CB3837',
  pnpm: '#F69220',
  yarn: '#2C8EBB',
  venv: '#3776AB',
  conda: '#44A833',
  poetry: '#60A5FA',
  rust: '#DEA584',
  go: '#00ADD8',
  'java-maven': '#C71A36',
  'java-gradle': '#02303A',
  unknown: '#6B7280'
}

/**
 * Ensure backward compatibility: if a Project lacks projectType, default to 'npm'.
 */
export function ensureProjectType(project: Partial<Project> & Omit<Project, 'projectType'>): Project {
  return {
    ...project,
    projectType: project.projectType || 'npm'
  } as Project
}
