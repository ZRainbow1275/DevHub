import { z } from 'zod'

import { aiToolTypeSchema } from './tool-detect'

// source: 03-spec §3 — ExternalTerminalLauncher + ConsoleBridge data model (Zod single source).
// Base layer shared by F1 (read/inject), F3 (profile launch), F4 (tab relaunch).
// All new fields optional/defaulted for backward compatibility (R7-NO-DELETE / NO-EMOJI).

export const terminalKindSchema = z.enum(['wt', 'pwsh', 'powershell', 'cmd', 'conhost'])
export type TerminalKind = z.infer<typeof terminalKindSchema>

export const terminalLaunchTargetSchema = z.enum(['managed-workspace', 'external-terminal'])
export type TerminalLaunchTarget = z.infer<typeof terminalLaunchTargetSchema>

// source: 03-spec §3 — terminal probe result (detect order wt -> pwsh -> powershell -> cmd -> conhost).
export const terminalInfoSchema = z.object({
  kind: terminalKindSchema,
  path: z.string(),
  available: z.boolean(),
  isDefault: z.boolean().default(false),
  version: z.string().optional()
}).strict()
export type TerminalInfo = z.infer<typeof terminalInfoSchema>

// source: 03-spec §3 / §5.1 — already-assembled launch spec (argv pre-resolved with danger flags by
// the double-gated trusted path; audit carries profileId/tabId/confirmedBy).
export const launchSpecAuditSchema = z.object({
  profileId: z.string().optional(),
  tabId: z.string().optional(),
  confirmedBy: z.string()
}).strict()
export type LaunchSpecAudit = z.infer<typeof launchSpecAuditSchema>

export const launchSpecSchema = z.object({
  id: z.string().uuid(),
  toolType: aiToolTypeSchema,
  bin: z.string().min(1),
  args: z.array(z.string()).default([]),
  cwd: z.string().min(1),
  env: z.record(z.string(), z.string()).default({}),
  terminalKind: terminalKindSchema,
  title: z.string().optional(),
  // source: 03-spec §5.1 / 05-spec §5.4 — danger argv that arrived via the double-gated trusted path
  // (resolveDangerArgs / ProfileService.buildLaunchPlan). `args` is treated as UNTRUSTED and re-validated
  // by the launcher allowlist (danger flags REJECTED there); only these pre-vetted danger flags are
  // appended AFTER validation. Server-only: the renderer-facing IPC handler strips this so danger argv
  // can never enter via a raw terminal:launch call.
  trustedDangerArgs: z.array(z.string()).default([]),
  audit: launchSpecAuditSchema
}).strict()
export type LaunchSpec = z.infer<typeof launchSpecSchema>

export const launchErrorKindSchema = z.enum([
  'bin-not-found',
  'terminal-not-found',
  'invalid-cwd',
  'spawn-failed',
  'arg-rejected',
  'unknown'
])
export type LaunchErrorKind = z.infer<typeof launchErrorKindSchema>

export const launchResultSchema = z.object({
  ok: z.boolean(),
  // Attachable target PID for ConsoleBridge read/inject. For wt.exe this is present only when the Windows
  // Terminal tab-shell resolver proves the real shell pid; never substitute the raw wt.exe wrapper pid.
  pid: z.number().int().positive().optional(),
  // Raw process id returned by spawn(); for wt.exe this may be only the thin launcher/wrapper pid.
  terminalPid: z.number().int().positive().optional(),
  hwndHint: z.number().int().optional(),
  error: z.string().optional(),
  errorKind: launchErrorKindSchema.optional()
}).strict()
export type LaunchResult = z.infer<typeof launchResultSchema>

// source: 03-spec §3 / §5.2 — ConsoleBridge read-tail (AttachConsole + ReadConsoleOutputCharacterW).
export const consoleReadRequestSchema = z.object({
  pid: z.number().int().positive(),
  lines: z.number().int().min(1).max(500).default(80),
  maxChars: z.number().int().positive().default(20000)
}).strict()
export type ConsoleReadRequest = z.infer<typeof consoleReadRequestSchema>

export const consoleReadDegradeSchema = z.enum(['title-only', 'unavailable'])
export type ConsoleReadDegrade = z.infer<typeof consoleReadDegradeSchema>

export const consoleReadResultSchema = z.object({
  ok: z.boolean(),
  pid: z.number().int().positive(),
  text: z.string().optional(),
  title: z.string().max(1024).optional(),
  lineCount: z.number().int().nonnegative().optional(),
  attached: z.boolean().default(false),
  degradedTo: consoleReadDegradeSchema.optional(),
  error: z.string().optional()
}).strict()
export type ConsoleReadResult = z.infer<typeof consoleReadResultSchema>

// A successful read/AttachConsole operation does not prove that the target's CONIN$ can be opened
// for writing. Keep the target-specific capability explicit so the renderer never labels a
// read-only external console as interactive.
export const consoleTargetCapabilityModeSchema = z.enum([
  'console-bridge-rw',
  'console-bridge-ro',
  'unavailable'
])
export type ConsoleTargetCapabilityMode = z.infer<typeof consoleTargetCapabilityModeSchema>

export const consoleTargetCapabilityRequestSchema = z.object({
  pid: z.number().int().positive()
}).strict()
export type ConsoleTargetCapabilityRequest = z.infer<typeof consoleTargetCapabilityRequestSchema>

export const consoleTargetCapabilityResultSchema = z.object({
  pid: z.number().int().positive(),
  mode: consoleTargetCapabilityModeSchema,
  readable: z.boolean(),
  writable: z.boolean(),
  reason: z.string().optional(),
  checkedAt: z.number().int().nonnegative()
}).strict()
export type ConsoleTargetCapabilityResult = z.infer<typeof consoleTargetCapabilityResultSchema>

// source: 03-spec §3 / §5.2 — ConsoleBridge inject (AttachConsole + CreateFileW(CONIN$) + WriteConsoleInputW).
export const consoleInjectRequestSchema = z.object({
  pid: z.number().int().positive(),
  text: z.string(),
  appendEnter: z.boolean().default(true),
  // bound aligned with consoleBridgeInjectParamsSchema (console-bridge-rpc.ts) so the client-facing
  // contract rejects the same out-of-range pacing the transport rejects (finding #26 — no bound drift).
  charDelayMs: z.number().int().nonnegative().max(1000).default(5)
}).strict()
export type ConsoleInjectRequest = z.infer<typeof consoleInjectRequestSchema>

export const consoleInjectErrorKindSchema = z.enum([
  'attach_failed',
  'write_failed',
  'invalid_input',
  'target_dead',
  'bridge_unavailable'
])
export type ConsoleInjectErrorKind = z.infer<typeof consoleInjectErrorKindSchema>

export const consoleInjectResultSchema = z.object({
  ok: z.boolean(),
  pid: z.number().int().positive(),
  charsWritten: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
  errorKind: consoleInjectErrorKindSchema.optional()
}).strict()
export type ConsoleInjectResult = z.infer<typeof consoleInjectResultSchema>

// source: 03-spec §4 — terminal:detect response wrapper.
export const terminalDetectResultSchema = z.object({
  terminals: z.array(terminalInfoSchema).default([]),
  defaultKind: terminalKindSchema.optional(),
  detectedAt: z.number().int().nonnegative()
}).strict()
export type TerminalDetectResult = z.infer<typeof terminalDetectResultSchema>

// source: 03-spec §4 — console:probe (ConsoleBridge availability + degrade state).
export const consoleProbeResultSchema = z.object({
  available: z.boolean(),
  koffiLoaded: z.boolean().default(false),
  bridgeMode: z.enum(['resident', 'per-op-spawn']).default('resident'),
  degradedTo: consoleReadDegradeSchema.optional(),
  reason: z.string().optional(),
  checkedAt: z.number().int().nonnegative()
}).strict()
export type ConsoleProbeResult = z.infer<typeof consoleProbeResultSchema>

// DevHub-owned PTY sessions are distinct from ConsoleBridge attachments: these processes are
// created and fully managed by DevHub, so they support native terminal input, resize, output
// streaming, and deterministic cleanup. Existing external terminal processes remain on the
// truthful, limited ConsoleBridge path above.
export const managedTerminalShellSchema = z.enum(['default', 'pwsh', 'powershell', 'cmd', 'bash'])
export type ManagedTerminalShell = z.infer<typeof managedTerminalShellSchema>

export const managedTerminalProfileKindSchema = z.enum([
  'system-default',
  'pwsh',
  'powershell',
  'cmd',
  'git-bash',
  'bash',
  'sh'
])
export type ManagedTerminalProfileKind = z.infer<typeof managedTerminalProfileKindSchema>

export const managedTerminalProfileSchema = z.object({
  shell: managedTerminalShellSchema,
  available: z.boolean(),
  profileKind: managedTerminalProfileKindSchema,
  displayLabel: z.string().min(1).max(80),
  reason: z.string().min(1).max(500).optional()
}).strict()
export type ManagedTerminalProfile = z.infer<typeof managedTerminalProfileSchema>

export const managedTerminalStatusSchema = z.enum(['running', 'exited'])
export type ManagedTerminalStatus = z.infer<typeof managedTerminalStatusSchema>

export const managedTerminalLaunchModeSchema = z.enum(['shell', 'ai-tool', 'profile', 'tab'])
export type ManagedTerminalLaunchMode = z.infer<typeof managedTerminalLaunchModeSchema>

export const managedTerminalSessionSchema = z.object({
  id: z.string().uuid(),
  pid: z.number().int().positive(),
  title: z.string().min(1).max(160),
  cwd: z.string().min(1),
  ownerTaskId: z.string().min(1).nullable().default(null),
  ownerTaskStartedAt: z.number().int().positive().optional(),
  shell: managedTerminalShellSchema,
  // Optional only for old persisted/in-flight session snapshots. Every newly
  // created generic shell echoes the exact profile resolved by main.
  resolvedProfileKind: managedTerminalProfileKindSchema.optional(),
  displayLabel: z.string().min(1).max(80).optional(),
  launchMode: managedTerminalLaunchModeSchema.default('shell'),
  toolType: aiToolTypeSchema.nullable().default(null),
  profileId: z.string().min(1).nullable().default(null),
  tabId: z.string().min(1).nullable().default(null),
  stableKey: z.string().min(1).nullable().default(null),
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(4).max(200),
  status: managedTerminalStatusSchema,
  createdAt: z.number().int().nonnegative(),
  processStartedAt: z.number().int().positive().optional(),
  exitedAt: z.number().int().nonnegative().nullable().default(null),
  exitCode: z.number().int().nullable().default(null),
  signal: z.number().int().nullable().default(null)
}).strict()
export type ManagedTerminalSession = z.infer<typeof managedTerminalSessionSchema>

export const managedTerminalCapabilitiesSchema = z.object({
  available: z.boolean(),
  backend: z.literal('node-pty'),
  profiles: z.array(managedTerminalProfileSchema).max(5).default([]),
  reason: z.string().optional(),
  checkedAt: z.number().int().nonnegative()
}).strict()
export type ManagedTerminalCapabilities = z.infer<typeof managedTerminalCapabilitiesSchema>

export const managedTerminalCreateRequestSchema = z.object({
  cwd: z.string().min(1),
  title: z.string().min(1).max(160).optional(),
  ownerTaskId: z.string().min(1).optional(),
  toolType: aiToolTypeSchema.optional(),
  shell: managedTerminalShellSchema.default('default'),
  cols: z.number().int().min(20).max(500).default(100),
  rows: z.number().int().min(4).max(200).default(30),
  confirmedBy: z.string().min(3)
}).strict()
export type ManagedTerminalCreateRequest = z.infer<typeof managedTerminalCreateRequestSchema>

// Renderer identifies only the tracked task. Main accepts an exact Codex UUID only from the
// server-side Profile launch record that explicitly launched `codex resume <uuid>`.
export const managedTerminalResumeCodexRequestSchema = z.object({
  ownerTaskId: z.string().min(1),
  cols: z.number().int().min(20).max(500).default(100),
  rows: z.number().int().min(4).max(200).default(30),
  confirmedBy: z.string().min(3)
}).strict()
export type ManagedTerminalResumeCodexRequest = z.infer<typeof managedTerminalResumeCodexRequestSchema>

export const managedTerminalCreateResultSchema = z.object({
  ok: z.boolean(),
  available: z.boolean(),
  session: managedTerminalSessionSchema.optional(),
  error: z.string().optional()
}).strict()
export type ManagedTerminalCreateResult = z.infer<typeof managedTerminalCreateResultSchema>

export const managedTerminalSessionRequestSchema = z.object({
  sessionId: z.string().uuid()
}).strict()
export type ManagedTerminalSessionRequest = z.infer<typeof managedTerminalSessionRequestSchema>

export const managedTerminalWriteRequestSchema = managedTerminalSessionRequestSchema.extend({
  data: z.string().min(1).max(100_000)
}).strict()
export type ManagedTerminalWriteRequest = z.infer<typeof managedTerminalWriteRequestSchema>

export const managedTerminalResizeRequestSchema = managedTerminalSessionRequestSchema.extend({
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(4).max(200)
}).strict()
export type ManagedTerminalResizeRequest = z.infer<typeof managedTerminalResizeRequestSchema>

export const managedTerminalCloseRequestSchema = managedTerminalSessionRequestSchema.extend({
  confirmedBy: z.string().min(3)
}).strict()
export type ManagedTerminalCloseRequest = z.infer<typeof managedTerminalCloseRequestSchema>

export const managedTerminalOperationResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string().uuid(),
  session: managedTerminalSessionSchema.optional(),
  error: z.string().optional()
}).strict()
export type ManagedTerminalOperationResult = z.infer<typeof managedTerminalOperationResultSchema>

export const managedTerminalReadRequestSchema = managedTerminalSessionRequestSchema.extend({
  maxChars: z.number().int().min(1).max(200_000).default(100_000),
  afterSequence: z.number().int().nonnegative().optional()
}).strict()
export type ManagedTerminalReadRequest = z.infer<typeof managedTerminalReadRequestSchema>

// Optional on the existing read result so old callers and in-flight replies remain valid.
// This is the owned PTY lifecycle, not an inference from terminal output or input.
export const managedTerminalActivitySchema = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('idle'),
    evidence: z.literal('pty-lifecycle'),
    generation: z.number().int().nonnegative(),
    startedAt: z.number().int().positive().nullable()
  }).strict(),
  z.object({
    state: z.literal('active'),
    evidence: z.literal('pty-lifecycle'),
    generation: z.number().int().positive(),
    startedAt: z.number().int().positive()
  }).strict(),
  z.object({
    state: z.literal('unknown'),
    evidence: z.literal('pty-activity-unavailable'),
    generation: z.null(),
    startedAt: z.null()
  }).strict()
])
export type ManagedTerminalActivity = z.infer<typeof managedTerminalActivitySchema>

export const managedTerminalReadResultSchema = z.object({
  ok: z.boolean(),
  sessionId: z.string().uuid(),
  text: z.string(),
  sequence: z.number().int().nonnegative(),
  truncated: z.boolean().optional(),
  session: managedTerminalSessionSchema.optional(),
  activity: managedTerminalActivitySchema.optional(),
  error: z.string().optional()
}).strict()
export type ManagedTerminalReadResult = z.infer<typeof managedTerminalReadResultSchema>

export const managedTerminalListResultSchema = z.object({
  sessions: z.array(managedTerminalSessionSchema),
  listedAt: z.number().int().nonnegative()
}).strict()
export type ManagedTerminalListResult = z.infer<typeof managedTerminalListResultSchema>

export const managedTerminalOutputEventSchema = z.object({
  sessionId: z.string().uuid(),
  data: z.string(),
  sequence: z.number().int().nonnegative(),
  emittedAt: z.number().int().nonnegative()
}).strict()
export type ManagedTerminalOutputEvent = z.infer<typeof managedTerminalOutputEventSchema>

export const managedTerminalExitEventSchema = z.object({
  sessionId: z.string().uuid(),
  exitCode: z.number().int().nullable(),
  signal: z.number().int().nullable().default(null),
  exitedAt: z.number().int().nonnegative()
}).strict()
export type ManagedTerminalExitEvent = z.infer<typeof managedTerminalExitEventSchema>
