import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import {
  ENVIRONMENT_UPDATE_CHANNELS, environmentUpdateSnapshotSchema, environmentUpdatePlanSchema, environmentUpdateOperationSchema,
  updateCheckRequestSchema, updateAutomaticRequestSchema, updateTargetRequestSchema, updatePrepareRequestSchema,
  updateVerifyRequestSchema, updateActivateRequestSchema, updateRecheckRequestSchema, updateCancelRequestSchema, updateRecoverRequestSchema
} from '@shared/schemas/environment-update'
import { withRateLimit, RATE_LIMITS } from '../utils/rateLimiter'
import type { EnvironmentUpdateService } from '../services/update/EnvironmentUpdateService'

export function setupEnvironmentUpdateHandlers(service: EnvironmentUpdateService, options: { authorizeSender: (event: IpcMainInvokeEvent) => boolean }): void {
  const channels = ENVIRONMENT_UPDATE_CHANNELS
  const register = <T extends z.ZodType, R extends z.ZodType>(channel: string, request: T, response: R, handler: (request: z.output<T>) => Promise<z.input<R>>): void => {
    ipcMain.handle(channel, withRateLimit(channel, channel === channels.inventory ? RATE_LIMITS.QUERY : RATE_LIMITS.ACTION, async (event: IpcMainInvokeEvent, input: unknown) => {
      if (!options.authorizeSender(event)) throw new Error('E_UPDATE_SENDER_UNAUTHORIZED')
      return response.parse(await handler(request.parse(input)))
    }))
  }
  register(channels.inventory, z.undefined(), environmentUpdateSnapshotSchema, () => service.inventory())
  register(channels.check, updateCheckRequestSchema, environmentUpdateSnapshotSchema, request => service.check(request))
  register(channels.setAutomatic, updateAutomaticRequestSchema, environmentUpdateSnapshotSchema, request => service.setAutomatic(request))
  register(channels.plan, updateTargetRequestSchema, environmentUpdatePlanSchema, request => service.plan(request))
  register(channels.prepare, updatePrepareRequestSchema, environmentUpdateOperationSchema, request => service.prepare(request))
  register(channels.verify, updateVerifyRequestSchema, environmentUpdateOperationSchema, request => service.verify(request))
  register(channels.activate, updateActivateRequestSchema, environmentUpdateOperationSchema, request => service.activate(request))
  register(channels.recheck, updateRecheckRequestSchema, environmentUpdateSnapshotSchema, request => service.recheck(request))
  register(channels.cancel, updateCancelRequestSchema, environmentUpdateSnapshotSchema, request => service.cancel(request))
  register(channels.recover, updateRecoverRequestSchema, environmentUpdateSnapshotSchema, request => service.recover(request))
}
export function cleanupEnvironmentUpdateHandlers(): void {
  for (const channel of Object.values(ENVIRONMENT_UPDATE_CHANNELS)) ipcMain.removeHandler(channel)
}
