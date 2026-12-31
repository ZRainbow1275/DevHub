import { z } from 'zod'

export const closePreferenceSchema = z.enum(['unset', 'tray', 'quit'])
export type ClosePreference = z.infer<typeof closePreferenceSchema>
export const CLOSE_PREFERENCE_WRITE_ERROR = 'E_SETTINGS_WRITE:close preference'

export const ownedWorkSchema = z.object({
  id: z.string().min(1).max(260),
  title: z.string().min(1).max(260),
  state: z.enum(['active', 'unknown']),
  evidence: z.enum(['owned-child', 'owned-executor', 'pty-lifecycle', 'pty-activity-unavailable', 'owned-update-operation']),
  startedAt: z.number().int().nonnegative()
}).strict()
export type OwnedWork = z.infer<typeof ownedWorkSchema>

export const windowCloseRequestSchema = z.object({
  requestId: z.string().uuid(),
  kind: z.enum(['preference', 'owned-work']),
  origin: z.enum(['close', 'quit']),
  work: z.array(ownedWorkSchema).max(256)
}).strict()
export type WindowCloseRequest = z.infer<typeof windowCloseRequestSchema>

export const windowCloseResolveSchema = z.object({
  requestId: z.string().uuid(),
  choice: z.enum(['tray', 'quit', 'cancel']),
  confirmOwned: z.boolean().default(false)
}).strict()
export type WindowCloseResolve = z.infer<typeof windowCloseResolveSchema>

export const windowCloseResultSchema = z.object({
  status: z.enum(['confirmation', 'hidden', 'quitting', 'cancelled', 'failed']),
  request: windowCloseRequestSchema.nullable(),
  error: z.string().max(1024).optional()
}).strict()
export type WindowCloseResult = z.infer<typeof windowCloseResultSchema>
