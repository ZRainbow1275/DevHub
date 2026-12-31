import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ProcessInfo } from '@shared/types-extended'
import {
  processHistoryBatchResponseSchema,
  processHistoryReadResultSchema,
  type ProcessHistory,
  type ProcessHistoryReadResult,
} from '@shared/schemas/r8-runtime'
import { processIdentityForProcess } from './useProcessTag'

const PROCESS_HISTORY_CACHE_TTL_MS = 30_000
const PROCESS_HISTORY_CACHE_MAX = 256
let processHistorySource: unknown = null
const sharedHistories = new Map<string, ProcessHistory>()
const sharedHistoryRevisions = new Map<string, number>()
const sharedHistoryLoadedAt = new Map<string, number>()
const sharedHistoryStatuses = new Map<string, ProcessHistoryLoadStatus>()
const sharedHistoryRequestGenerations = new Map<string, number>()
const sharedHistoryFlights = new Map<string, SharedHistoryRequest>()
const sharedHistoryLru = new Map<string, true>()
const sharedHistorySubscribers = new Set<() => void>()

interface SharedHistoryRequest {
  promise: Promise<ProcessHistoryReadResult>
  generation: number
}

function notifyHistorySubscribers(): void {
  for (const subscriber of sharedHistorySubscribers) subscriber()
}

function touchHistoryIdentity(identity: string): void {
  sharedHistoryLru.delete(identity)
  sharedHistoryLru.set(identity, true)
}

function pruneHistoryCache(): void {
  while (sharedHistoryLru.size > PROCESS_HISTORY_CACHE_MAX) {
    const oldest = [...sharedHistoryLru.keys()].find(identity => !sharedHistoryFlights.has(identity))
    if (!oldest) return
    sharedHistoryLru.delete(oldest)
    sharedHistories.delete(oldest)
    sharedHistoryRevisions.delete(oldest)
    sharedHistoryLoadedAt.delete(oldest)
    sharedHistoryStatuses.delete(oldest)
    sharedHistoryRequestGenerations.delete(oldest)
  }
}

function registerHistoryFlight(
  identity: string,
  promise: Promise<ProcessHistoryReadResult>
): SharedHistoryRequest {
  const request = { promise, generation: nextHistoryRequestGeneration(identity) }
  sharedHistoryFlights.set(identity, request)
  touchHistoryIdentity(identity)
  const clear = () => {
    if (sharedHistoryFlights.get(identity) === request) sharedHistoryFlights.delete(identity)
  }
  void promise.then(clear, clear)
  return request
}

export interface ProcessHistoryLoadStatus {
  state: 'idle' | 'pending' | 'available' | 'degraded' | 'error'
  reason?: string
}

function nextHistoryRequestGeneration(identity: string): number {
  const next = (sharedHistoryRequestGenerations.get(identity) ?? 0) + 1
  sharedHistoryRequestGenerations.set(identity, next)
  return next
}

function unavailableHistoryError(reason: string): Error & { code: 'E_HISTORY_UNAVAILABLE' } {
  return Object.assign(new Error(`E_HISTORY_UNAVAILABLE: ${reason}`), { code: 'E_HISTORY_UNAVAILABLE' as const })
}

function ensureProcessHistorySource(source: unknown): void {
  if (processHistorySource === source) return
  processHistorySource = source
  sharedHistories.clear()
  sharedHistoryRevisions.clear()
  sharedHistoryLoadedAt.clear()
  sharedHistoryStatuses.clear()
  sharedHistoryRequestGenerations.clear()
  sharedHistoryFlights.clear()
  sharedHistoryLru.clear()
}

export function useProcessHistory24h() {
  if (window.devhub?.systemProcess) ensureProcessHistorySource(window.devhub.systemProcess)
  const [histories, setHistories] = useState<Map<string, ProcessHistory>>(() => new Map(sharedHistories))
  const [historyStatuses, setHistoryStatuses] = useState<Map<string, ProcessHistoryLoadStatus>>(
    () => new Map(sharedHistoryStatuses)
  )
  useEffect(() => {
    const sync = () => {
      setHistories(new Map(sharedHistories))
      setHistoryStatuses(new Map(sharedHistoryStatuses))
    }
    sharedHistorySubscribers.add(sync)
    sync()
    return () => { sharedHistorySubscribers.delete(sync) }
  }, [])
  const syncSharedHistories = useCallback(() => {
    pruneHistoryCache()
    notifyHistorySubscribers()
  }, [])
  const publishStatuses = useCallback((updates: Array<[string, ProcessHistoryLoadStatus]>) => {
    for (const [identity, status] of updates) {
      sharedHistoryStatuses.set(identity, status)
      touchHistoryIdentity(identity)
    }
    pruneHistoryCache()
    notifyHistorySubscribers()
  }, [])

  const loadHistory = useCallback(async (process: Pick<ProcessInfo, 'name' | 'workingDir'>): Promise<ProcessHistory> => {
    const identity = processIdentityForProcess(process)
    const source = window.devhub.systemProcess
    if (!source?.getProcessHistory24h) {
      const failure = unavailableHistoryError('24h history provider is not ready')
      publishStatuses([[identity, { state: 'error', reason: failure.message }]])
      throw failure
    }
    ensureProcessHistorySource(source)
    const cached = sharedHistories.get(identity)
    if (
      cached
      && sharedHistoryStatuses.get(identity)?.state === 'available'
      && Date.now() - (sharedHistoryLoadedAt.get(identity) ?? 0) < PROCESS_HISTORY_CACHE_TTL_MS
    ) {
      touchHistoryIdentity(identity)
      publishStatuses([[identity, { state: 'available' }]])
      syncSharedHistories()
      return cached
    }
    publishStatuses([[identity, { state: 'pending' }]])
    let request = sharedHistoryFlights.get(identity)
    if (!request) {
      const promise = source.getProcessHistory24h({
        exe: process.name,
        cwd: process.workingDir,
      }).then(response => {
        const parsed = processHistoryReadResultSchema.safeParse(response)
        if (!parsed.success) throw unavailableHistoryError('24h history response is unavailable or invalid')
        if (parsed.data.target !== identity) {
          throw unavailableHistoryError('24h history target does not match the request')
        }
        return parsed.data
      })
      request = registerHistoryFlight(identity, promise)
    }
    const requestGeneration = request.generation
    let result: ProcessHistoryReadResult
    try {
      result = await request.promise
    } catch (error) {
      const failure = error && typeof error === 'object' && 'code' in error && error.code === 'E_HISTORY_UNAVAILABLE'
        ? error as Error & { code: 'E_HISTORY_UNAVAILABLE' }
        : unavailableHistoryError(error instanceof Error ? error.message : String(error))
      if (sharedHistoryRequestGenerations.get(identity) !== requestGeneration) {
        const status = sharedHistoryStatuses.get(identity)
        if (status) publishStatuses([[identity, status]])
        const current = sharedHistories.get(identity)
        if (current) return current
      } else {
        publishStatuses([[identity, { state: 'error', reason: failure.message }]])
      }
      throw failure
    }
    if (sharedHistoryRequestGenerations.get(identity) !== requestGeneration) {
      const status = sharedHistoryStatuses.get(identity)
      if (status) publishStatuses([[identity, status]])
      const current = sharedHistories.get(identity)
      syncSharedHistories()
      if (current) return current
      throw unavailableHistoryError('A newer history availability result is already active')
    }
    if (!result.available) {
      publishStatuses([[identity, { state: 'degraded', reason: result.unavailableReason }]])
      throw unavailableHistoryError(result.unavailableReason)
    }
    const current = sharedHistories.get(identity)
    const currentRevision = sharedHistoryRevisions.get(identity) ?? -1
    const history = result.history
    if (!current || result.revision > currentRevision) {
      sharedHistories.set(identity, history)
      sharedHistoryRevisions.set(identity, result.revision)
    }
    touchHistoryIdentity(identity)
    sharedHistoryLoadedAt.set(identity, Date.now())
    publishStatuses([[identity, { state: 'available' }]])
    syncSharedHistories()
    return sharedHistories.get(identity) ?? history
  }, [publishStatuses, syncSharedHistories])

  const loadHistories = useCallback(async (processes: Array<Pick<ProcessInfo, 'name' | 'workingDir'>>) => {
    const source = window.devhub.systemProcess
    const uniqueProcesses = new Map<string, Pick<ProcessInfo, 'name' | 'workingDir'>>()
    for (const process of processes) {
      uniqueProcesses.set(processIdentityForProcess(process), process)
    }
    const identities = [...uniqueProcesses.keys()]
    if (identities.length === 0) return []
    ensureProcessHistorySource(source)
    const now = Date.now()
    const staleIdentities = identities.filter(identity => (
      !sharedHistories.has(identity)
      || sharedHistoryStatuses.get(identity)?.state !== 'available'
      || now - (sharedHistoryLoadedAt.get(identity) ?? 0) >= PROCESS_HISTORY_CACHE_TTL_MS
    ))
    if (staleIdentities.length === 0) {
      publishStatuses(identities.map(identity => [identity, { state: 'available' }]))
      syncSharedHistories()
      return identities.flatMap(identity => {
        const history = sharedHistories.get(identity)
        return history ? [history] : []
      })
    }
    publishStatuses(staleIdentities.map(identity => [identity, { state: 'pending' }]))

    const missingIdentities = staleIdentities.filter(identity => !sharedHistoryFlights.has(identity))
    if (missingIdentities.length > 0) {
      if (!source?.getProcessHistoryBatch) {
        const failure = unavailableHistoryError('batch history provider is not ready')
        publishStatuses(missingIdentities.map(identity => [identity, { state: 'error', reason: failure.message }]))
        throw failure
      }
      const batchPromise = source.getProcessHistoryBatch(missingIdentities).then(response => {
        const parsed = processHistoryBatchResponseSchema.safeParse(response)
        if (!parsed.success) throw unavailableHistoryError('batch history response is unavailable or invalid')
        const histories = parsed.data.histories
        if (
          histories.length !== missingIdentities.length
          || histories.some((history, index) => history.target !== missingIdentities[index])
        ) throw unavailableHistoryError('batch history targets do not match the request')
        return histories
      })
      missingIdentities.forEach((identity, index) => {
        registerHistoryFlight(identity, batchPromise.then(histories => histories[index]!))
      })
    }
    const requests = staleIdentities.map(identity => sharedHistoryFlights.get(identity)!)
    const settled = await Promise.all(requests.map(request => request.promise.then(
      value => ({ success: true as const, value }),
      error => ({ success: false as const, error })
    )))
    const statusUpdates: Array<[string, ProcessHistoryLoadStatus]> = []
    let firstFailure: (Error & { code: 'E_HISTORY_UNAVAILABLE' }) | null = null
    settled.forEach((outcome, index) => {
      const identity = staleIdentities[index]
      if (!identity) return
      const request = requests[index]
      if (!request || request.generation !== sharedHistoryRequestGenerations.get(identity)) {
        const status = sharedHistoryStatuses.get(identity)
        if (status) statusUpdates.push([identity, status])
        return
      }
      if (!outcome.success) {
        const failure = outcome.error && typeof outcome.error === 'object' && 'code' in outcome.error
          && outcome.error.code === 'E_HISTORY_UNAVAILABLE'
          ? outcome.error as Error & { code: 'E_HISTORY_UNAVAILABLE' }
          : unavailableHistoryError(outcome.error instanceof Error ? outcome.error.message : String(outcome.error))
        firstFailure ??= failure
        statusUpdates.push([identity, { state: 'error', reason: failure.message }])
        return
      }
      const result = outcome.value
      if (!result.available) {
        statusUpdates.push([identity, { state: 'degraded', reason: result.unavailableReason }])
        return
      }
      const current = sharedHistories.get(identity)
      const currentRevision = sharedHistoryRevisions.get(identity) ?? -1
      if (!current || result.revision > currentRevision) {
        sharedHistories.set(identity, result.history)
        sharedHistoryRevisions.set(identity, result.revision)
      }
      touchHistoryIdentity(identity)
      sharedHistoryLoadedAt.set(identity, Date.now())
      statusUpdates.push([identity, { state: 'available' }])
    })
    publishStatuses(statusUpdates)
    syncSharedHistories()
    if (firstFailure) throw firstFailure
    return identities.flatMap(identity => {
      const history = sharedHistories.get(identity)
      return history ? [history] : []
    })
  }, [publishStatuses, syncSharedHistories])

  const getHistory = useCallback((process: Pick<ProcessInfo, 'name' | 'workingDir'>): ProcessHistory | undefined => {
    return histories.get(processIdentityForProcess(process))
  }, [histories])

  const getHistoryStatus = useCallback((process: Pick<ProcessInfo, 'name' | 'workingDir'>): ProcessHistoryLoadStatus => {
    return historyStatuses.get(processIdentityForProcess(process)) ?? { state: 'idle' }
  }, [historyStatuses])

  const knownKeys = useMemo(() => new Set(histories.keys()), [histories])

  return { getHistory, getHistoryStatus, loadHistory, loadHistories, knownKeys }
}
