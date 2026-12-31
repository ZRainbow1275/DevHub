import { z } from 'zod'

export const projectScanModeSchema = z.enum(['smart', 'common', 'directory'])

export const projectScanStartRequestSchema = z.object({
  mode: projectScanModeSchema,
  rootPath: z.string().trim().min(1).max(1024).optional(),
}).strict().superRefine((value, context) => {
  if (value.mode === 'directory' && !value.rootPath) {
    context.addIssue({
      code: 'custom',
      message: 'rootPath is required for a directory scan',
      path: ['rootPath'],
    })
  }
  if (value.mode !== 'directory' && value.rootPath !== undefined) {
    context.addIssue({
      code: 'custom',
      message: 'rootPath is only valid for a directory scan',
      path: ['rootPath'],
    })
  }
})

export const projectScanCancelRequestSchema = z.object({
  jobId: z.string().uuid(),
}).strict()

export type ProjectScanStartRequestInput = z.infer<typeof projectScanStartRequestSchema>
export type ProjectScanCancelRequestInput = z.infer<typeof projectScanCancelRequestSchema>
