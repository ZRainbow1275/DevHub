import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { AiToolTypeValue } from '@shared/schemas/tool-detect'
import type { TerminalKind, TerminalLaunchTarget } from '@shared/schemas/external-terminal'
import {
  tabSessionSchema,
  type TabSession
} from '@shared/schemas/tab-session'
import {
  computeStableKey,
  decryptEnvSnapshot,
  filterEnvSnapshot,
  hashCommand,
  parseDangerFlagsFromArgs,
  type SafeStorageBridge
} from './TabSessionService'
import type { TabSessionStore } from './TabSessionStore'

// source: 05-spec §5.1 — capture-current. Snapshot a running AI instance (an AITaskTracker active task
// or a Profile-launched session) into a persistable TabSession. toolType from the detected tool (incl
// antigravity); cwd from the instance workingDir; stableKey = hash(toolType + cwd + commandHash) and
// explicitly NOT pid/hwnd (AIAliasManager.ts:118-129); profileId backfilled when Profile-launched else
// undefined; dangerFlags reverse-parsed from the recorded launch argv; envSnapshot SAFE_ENV_KEYS-
// filtered with sensitive keys via the safeStorage envelope (raw tokens never stored). Persisted with
// status 'saved'.

export interface CaptureCurrentInput {
  // Identity / launch shape of the running instance.
  toolType: AiToolTypeValue
  // Instance working directory (AIAliasManager-source convention). Falls back to recorded launch cwd.
  cwd: string
  // The recorded launch command string (for the commandHash inside the stableKey). When absent the
  // bin+args are joined as the command.
  command?: string
  // The recorded launch argv (danger flags reverse-parsed from here; bare capture => all false).
  launchArgs?: string[]
  // Terminal used to host the instance (defaults to wt). Reused for relaunch.
  terminalKind?: TerminalKind
  launchTarget?: TerminalLaunchTarget
  // Profile linkage when Profile-launched; undefined => bare capture (re-launchable without a profile).
  profileId?: string
  // Raw process env at launch time; filtered through SAFE_ENV_KEYS + sensitive-key envelope.
  env?: Record<string, string | undefined>
  // Extra non-danger CLI args carried over for relaunch (danger flags are NOT carried here).
  extraArgs?: string[]
  // Optional explicit label; defaults to "<tool> · <cwd basename>".
  label?: string
}

const TOOL_LABEL: Partial<Record<AiToolTypeValue, string>> = {
  'claude-code': 'Claude',
  codex: 'Codex',
  'gemini-cli': 'Gemini',
  antigravity: 'Antigravity'
}

export interface TabCaptureServiceOptions {
  store: TabSessionStore
  now?: () => number
  // Injectable for tests; defaults to electron safeStorage.
  safeStorageBridge?: SafeStorageBridge
}

export class TabCaptureService {
  private readonly store: TabSessionStore
  private readonly now: () => number
  private readonly safeStorageBridge?: SafeStorageBridge

  constructor(options: TabCaptureServiceOptions) {
    this.store = options.store
    this.now = options.now ?? (() => Date.now())
    this.safeStorageBridge = options.safeStorageBridge
  }

  // Build a TabSession from a capture input WITHOUT persisting (pure; used by tests + crash snapshot).
  buildSession(input: CaptureCurrentInput): TabSession {
    if (!input.cwd || input.cwd.length === 0) {
      throw Object.assign(new Error('E_VALIDATION:cwd required for capture'), { code: 'E_VALIDATION' })
    }
    const command = input.command && input.command.length > 0
      ? input.command
      : `${input.toolType} ${(input.launchArgs ?? []).join(' ')}`.trim()
    const stableKey = computeStableKey({
      toolType: input.toolType,
      cwd: input.cwd,
      commandHash: hashCommand(command)
    })
    // dangerFlags reverse-parsed from the recorded launch argv (bare capture => all false).
    const dangerFlags = parseDangerFlagsFromArgs(input.launchArgs ?? [], input.toolType)
    // env filtered + sensitive keys enveloped (NEVER raw token); plain copy if no env captured.
    const envSnapshot = input.env ? filterEnvSnapshot(input.env, this.safeStorageBridge) : {}
    const ts = this.now()
    return tabSessionSchema.parse({
      id: randomUUID(),
      label: input.label && input.label.length > 0 ? input.label.slice(0, 120) : this.defaultLabel(input),
      toolType: input.toolType,
      profileId: input.profileId,
      cwd: input.cwd,
      terminalKind: input.terminalKind ?? 'wt',
      launchTarget: input.launchTarget ?? 'managed-workspace',
      dangerFlags,
      envSnapshot,
      extraArgs: input.extraArgs ?? [],
      status: 'saved',
      sortIndex: this.store.listSessions().length,
      stableKey,
      createdAt: ts,
      updatedAt: ts
    })
  }

  // Capture + persist (status 'saved').
  captureCurrent(input: CaptureCurrentInput): TabSession {
    return this.store.upsertSession(this.buildSession(input))
  }

  // Helper exposed for relaunch: decrypt a session's persisted env back into a launch env.
  decryptEnv(session: TabSession): Record<string, string> {
    return decryptEnvSnapshot(session.envSnapshot, this.safeStorageBridge)
  }

  private defaultLabel(input: CaptureCurrentInput): string {
    const tool = TOOL_LABEL[input.toolType] ?? input.toolType
    const dir = basename(input.cwd.replace(/[\\/]+$/, '')) || input.cwd
    return `${tool} · ${dir}`.slice(0, 120)
  }
}
