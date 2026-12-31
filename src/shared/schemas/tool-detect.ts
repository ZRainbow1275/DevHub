import { z } from 'zod'

// source: 01-spec §3.1 — antigravity (agy) added; all existing members preserved (R7-NO-DELETE).
export const toolNameSchema = z.enum(['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'copilot'])

// source: 01-spec §3.1 / 00-master-prd §3 — AIToolType single-source enum reused as profile/tab targetCli.
// Mirrors the hand-typed `AIToolType` union in types-extended.ts; 'antigravity' added additively,
// 'gemini-cli' kept (gemini and antigravity coexist; gemini ~2026-06 EOL).
export const aiToolTypeSchema = z.enum([
  'codex',
  'claude-code',
  'gemini-cli',
  'antigravity',
  'cursor',
  'opencode',
  'aider',
  'windsurf',
  'continue-dev',
  'cline',
  'other'
])
export type AiToolTypeValue = z.infer<typeof aiToolTypeSchema>

// source: 01-spec §3.1 — configurable tool signature registry (hot-updatable), supports
// gemini->antigravity rename and future renames. Patterns are serialized as strings so the
// registry round-trips through persistence/IPC (compiled to RegExp by the consuming service).
export const toolSignatureSchema = z.object({
  toolName: aiToolTypeSchema,
  processPatterns: z.array(z.string()).default([]),
  commandPatterns: z.array(z.string()).default([]),
  startupPatterns: z.array(z.string()).default([]),
  completionPatterns: z.array(z.string()).default([]),
  promptPatterns: z.array(z.string()).default([]),
  pathHints: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  updatedAt: z.number().int().nonnegative().optional()
}).strict()
export type ToolSignature = z.infer<typeof toolSignatureSchema>

export const toolSignatureRegistrySchema = z.object({
  signatures: z.array(toolSignatureSchema).default([]),
  version: z.number().int().nonnegative().default(0)
}).strict()
export type ToolSignatureRegistry = z.infer<typeof toolSignatureRegistrySchema>
export const toolDetectStrategySchema = z.enum([
  'path',
  'path-env',
  'where',
  'known-path',
  'user-override',
  'module-list',
  'not-found'
])
export const toolRecommendedParserSchema = z.enum([
  'ndjson',
  'shim',
  'line',
  'sse',
  'window-title',
  'stream-json',
  'stdout',
  'title'
])
export const toolCapabilitySchema = z.enum([
  'stream-json',
  'json-flag',
  'marker',
  'window-only',
  'resume',
  'exec',
  'print',
  'mcp',
  'permissions',
  'prompt',
  'window-title-detect',
  'gh-copilot'
])

export const toolDetectResultSchema = z.object({
  tool: toolNameSchema,
  found: z.boolean(),
  version: z.string().nullable(),
  path: z.string().nullable(),
  detectStrategy: toolDetectStrategySchema,
  recommendedParser: toolRecommendedParserSchema.nullable(),
  capabilities: z.array(toolCapabilitySchema),
  errors: z.array(z.string()).default([]),
  error: z.string().nullable().default(null),
  checkedAt: z.number().int().nonnegative(),
  detectedAt: z.number().int().nonnegative().optional()
}).strict().transform(result => ({
  ...result,
  detectedAt: result.detectedAt ?? result.checkedAt
}))

// source: 01-spec §3.1 — detection state carries exactly one result per known tool.
// The cap is derived from `toolNameSchema` length (future-proof) rather than a hardcoded
// count, so adding tools (antigravity added this round; possible future renames) cannot
// silently break the state contract again.
const TOOL_COUNT = toolNameSchema.options.length

export const toolDetectionStateSchema = z.object({
  results: z.array(toolDetectResultSchema).length(TOOL_COUNT),
  lastFullScanAt: z.number().int().nonnegative(),
  scanDurationMs: z.number().int().nonnegative(),
  errors: z.array(z.string()).default([])
}).strict()

export const toolDetectAllRequestSchema = z.object({
  force: z.boolean().optional()
}).strict().optional()

export const toolDetectOneRequestSchema = z.object({
  tool: toolNameSchema,
  force: z.boolean().optional()
}).strict()

export const toolOverrideRequestSchema = z.object({
  tool: toolNameSchema,
  path: z.string().min(1),
  confirmedBy: z.string().min(3).optional()
}).strict()

export const toolOverrideResponseSchema = z.object({
  tool: toolNameSchema,
  path: z.string().min(1),
  version: z.string().nullable().optional()
}).strict()

export const toolClearOverrideRequestSchema = z.object({
  tool: toolNameSchema,
  confirmedBy: z.string().min(3).optional()
}).strict()

export const toolClearOverrideResponseSchema = z.object({
  tool: toolNameSchema,
  cleared: z.boolean(),
  previousPath: z.string().min(1).nullable()
}).strict()

export type ToolName = z.infer<typeof toolNameSchema>
export type ToolDetectStrategy = z.infer<typeof toolDetectStrategySchema>
export type ToolRecommendedParser = z.infer<typeof toolRecommendedParserSchema>
export type ToolCapability = z.infer<typeof toolCapabilitySchema>
export type ToolDetectResult = z.infer<typeof toolDetectResultSchema>
export type ToolDetectionState = z.infer<typeof toolDetectionStateSchema>
export type ToolDetectAllRequest = z.infer<typeof toolDetectAllRequestSchema>
export type ToolDetectOneRequest = z.infer<typeof toolDetectOneRequestSchema>
export type ToolOverrideRequest = z.infer<typeof toolOverrideRequestSchema>
export type ToolOverrideResponse = z.infer<typeof toolOverrideResponseSchema>
export type ToolClearOverrideRequest = z.infer<typeof toolClearOverrideRequestSchema>
export type ToolClearOverrideResponse = z.infer<typeof toolClearOverrideResponseSchema>
