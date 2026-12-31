import { z } from 'zod'

import {
  PROCESS_COLUMN_VALUES,
  PROCESS_DEFAULT_SORT_VALUES,
  PROCESS_DENSITY_VALUES,
  PROCESS_GROUP_BY_VALUES,
  PROCESS_SORT_DIRECTION_VALUES,
  PROCESS_VIEW_VALUES,
  PROCESS_ZOMBIE_POLICY_VALUES,
} from '../types'

const processNameSchema = z.string().min(1).max(260).refine(value => !value.includes('\0'), {
  message: 'process name must not contain NUL',
})

export const processSettingsSchema = z.object({
  enabled: z.boolean(),
  scanInterval: z.number().int().min(1_000).max(120_000),
  defaultView: z.enum(PROCESS_VIEW_VALUES),
  density: z.enum(PROCESS_DENSITY_VALUES),
  visibleColumns: z.array(z.enum(PROCESS_COLUMN_VALUES)).max(PROCESS_COLUMN_VALUES.length),
  defaultSort: z.enum(PROCESS_DEFAULT_SORT_VALUES),
  defaultSortDirection: z.enum(PROCESS_SORT_DIRECTION_VALUES),
  groupBy: z.enum(PROCESS_GROUP_BY_VALUES),
  loadDeepFields: z.boolean(),
  showSystemProcesses: z.boolean(),
  showProtectedProcesses: z.boolean(),
  historyRetentionDays: z.number().int().min(1).max(30),
  autoCleanZombies: z.boolean(),
  zombiePolicy: z.enum(PROCESS_ZOMBIE_POLICY_VALUES),
  zombieThresholdMinutes: z.number().int().min(1).max(1_440),
  cpuWarningThreshold: z.number().min(10).max(100),
  memoryWarningThresholdMB: z.number().int().min(64).max(32_768),
  alertDurationSeconds: z.number().int().min(0).max(300),
  alertCooldownMinutes: z.number().int().min(1).max(1_440),
  whitelist: z.array(processNameSchema).max(128),
  blacklist: z.array(processNameSchema).max(128),
}).strict()

export const processSettingsUpdateSchema = processSettingsSchema.partial().strict()

export type ProcessSettingsInput = z.infer<typeof processSettingsSchema>
export type ProcessSettingsUpdate = z.infer<typeof processSettingsUpdateSchema>
