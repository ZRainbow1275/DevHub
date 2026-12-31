import { z } from 'zod'
import { consoleTargetCapabilityModeSchema } from './external-terminal'

// source: 0602/03-spec §5.2 — ConsoleBridge utility-process RPC protocol (main <-> bridge).
// Internal transport contract only (not exposed to renderer). All payloads validated both ways.

export const consoleBridgeRpcMethodSchema = z.enum(['probe', 'target-capability', 'read-title', 'read-tail', 'inject'])
export type ConsoleBridgeRpcMethod = z.infer<typeof consoleBridgeRpcMethodSchema>

export const consoleBridgeReadParamsSchema = z.object({
  pid: z.number().int().positive(),
  lines: z.number().int().min(1).max(500).default(80),
  maxChars: z.number().int().positive().default(20000)
}).strict()
export type ConsoleBridgeReadParams = z.infer<typeof consoleBridgeReadParamsSchema>

export const consoleBridgeTargetCapabilityParamsSchema = z.object({
  pid: z.number().int().positive()
}).strict()
export type ConsoleBridgeTargetCapabilityParams = z.infer<typeof consoleBridgeTargetCapabilityParamsSchema>

export const consoleBridgeInjectParamsSchema = z.object({
  pid: z.number().int().positive(),
  text: z.string(),
  appendEnter: z.boolean().default(true),
  charDelayMs: z.number().int().nonnegative().max(1000).default(5)
}).strict()
export type ConsoleBridgeInjectParams = z.infer<typeof consoleBridgeInjectParamsSchema>

export const consoleBridgeRpcRequestSchema = z.discriminatedUnion('method', [
  z.object({ id: z.string().min(1), method: z.literal('probe') }).strict(),
  z.object({ id: z.string().min(1), method: z.literal('target-capability'), params: consoleBridgeTargetCapabilityParamsSchema }).strict(),
  z.object({ id: z.string().min(1), method: z.literal('read-title'), params: consoleBridgeTargetCapabilityParamsSchema }).strict(),
  z.object({ id: z.string().min(1), method: z.literal('read-tail'), params: consoleBridgeReadParamsSchema }).strict(),
  z.object({ id: z.string().min(1), method: z.literal('inject'), params: consoleBridgeInjectParamsSchema }).strict()
])
export type ConsoleBridgeRpcRequest = z.infer<typeof consoleBridgeRpcRequestSchema>

export const consoleBridgeProbeResultSchema = z.object({
  available: z.boolean(),
  koffiLoaded: z.boolean(),
  reason: z.string().optional()
}).strict()
export type ConsoleBridgeProbeResult = z.infer<typeof consoleBridgeProbeResultSchema>

export const consoleBridgeTargetCapabilityResultSchema = z.object({
  pid: z.number().int().positive(),
  mode: consoleTargetCapabilityModeSchema,
  readable: z.boolean(),
  writable: z.boolean(),
  reason: z.string().optional()
}).strict()
export type ConsoleBridgeTargetCapabilityResult = z.infer<typeof consoleBridgeTargetCapabilityResultSchema>

export const consoleBridgeReadResultSchema = z.object({
  ok: z.boolean(),
  pid: z.number().int().positive(),
  text: z.string().optional(),
  title: z.string().max(1024).optional(),
  lineCount: z.number().int().nonnegative().optional(),
  attached: z.boolean().default(false),
  degradedTo: z.enum(['title-only', 'unavailable']).optional(),
  error: z.string().optional()
}).strict()
export type ConsoleBridgeReadResult = z.infer<typeof consoleBridgeReadResultSchema>

export const consoleBridgeTitleResultSchema = z.object({
  ok: z.boolean(),
  pid: z.number().int().positive(),
  title: z.string().max(1024).optional(),
  attached: z.boolean().default(false),
  error: z.string().optional()
}).strict()
export type ConsoleBridgeTitleResult = z.infer<typeof consoleBridgeTitleResultSchema>

export const consoleBridgeInjectResultSchema = z.object({
  ok: z.boolean(),
  pid: z.number().int().positive(),
  charsWritten: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
  errorKind: z.enum(['attach_failed', 'write_failed', 'invalid_input', 'target_dead', 'bridge_unavailable']).optional()
}).strict()
export type ConsoleBridgeInjectResult = z.infer<typeof consoleBridgeInjectResultSchema>

export const consoleBridgeRpcResponseSchema = z.object({
  id: z.string().min(1),
  method: consoleBridgeRpcMethodSchema,
  ok: z.boolean(),
  probe: consoleBridgeProbeResultSchema.optional(),
  capability: consoleBridgeTargetCapabilityResultSchema.optional(),
  titleRead: consoleBridgeTitleResultSchema.optional(),
  read: consoleBridgeReadResultSchema.optional(),
  inject: consoleBridgeInjectResultSchema.optional(),
  error: z.string().optional()
}).strict()
export type ConsoleBridgeRpcResponse = z.infer<typeof consoleBridgeRpcResponseSchema>
