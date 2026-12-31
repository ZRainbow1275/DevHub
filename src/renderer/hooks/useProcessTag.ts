import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ProcessInfo } from '@shared/types-extended'
import { processTagsListResponseSchema, type ProcessTag, type ProcessTagColor } from '@shared/schemas/r8-runtime'
import { buildProcessIdentityPair } from '@shared/process-tags-history'

let processTagSource: unknown = null
let cachedProcessTags: ProcessTag[] | null = null
let processTagRequestSource: unknown = null
let processTagRequest: Promise<ProcessTag[]> | null = null

export function processIdentityForProcess(process: Pick<ProcessInfo, 'name' | 'workingDir'>): string {
  return buildProcessIdentityPair(process.name, process.workingDir)
}

export function useProcessTagRegistry() {
  const sourceAtRender = window.devhub?.systemProcess
  const [tags, setTags] = useState<ProcessTag[]>(
    processTagSource === sourceAtRender && cachedProcessTags ? cachedProcessTags : []
  )
  const [loading, setLoading] = useState(false)

  const reloadTags = useCallback(async (force = true) => {
    const source = window.devhub.systemProcess
    if (!force && processTagSource === source && cachedProcessTags) {
      setTags(cachedProcessTags)
      return
    }
    setLoading(true)
    try {
      if (!processTagRequest || processTagRequestSource !== source) {
        processTagRequestSource = source
        const pending = source.listProcessTags().then(response => {
          const parsed = processTagsListResponseSchema.safeParse(response)
          return parsed.success ? parsed.data.tags : []
        })
        processTagRequest = pending
        void pending.then(
          () => {
            if (processTagRequest === pending) {
              processTagRequest = null
              processTagRequestSource = null
            }
          },
          () => {
            if (processTagRequest === pending) {
              processTagRequest = null
              processTagRequestSource = null
            }
          }
        )
      }
      const next = await processTagRequest
      processTagSource = source
      cachedProcessTags = next
      setTags(next)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    reloadTags(false).catch(() => setTags([]))
  }, [reloadTags])

  const tagByIdentity = useMemo(() => {
    const map = new Map<string, ProcessTag>()
    for (const tag of tags) {
      map.set(buildProcessIdentityPair(tag.exe, tag.cwd), tag)
    }
    return map
  }, [tags])

  const getTag = useCallback((process: Pick<ProcessInfo, 'name' | 'workingDir'>): ProcessTag | undefined => {
    return tagByIdentity.get(processIdentityForProcess(process))
  }, [tagByIdentity])

  const setTag = useCallback(async (
    process: Pick<ProcessInfo, 'name' | 'workingDir'>,
    tag: string,
    color?: ProcessTagColor,
    pinned?: boolean,
  ) => {
    const saved = await window.devhub.systemProcess.setProcessTag({
      exe: process.name,
      cwd: process.workingDir,
      tag,
      color,
      pinned,
    })
    setTags(current => {
      const next = [saved, ...current.filter(item => item.key !== saved.key)]
      processTagSource = window.devhub.systemProcess
      cachedProcessTags = next
      return next
    })
    return saved
  }, [])

  const removeTag = useCallback(async (process: Pick<ProcessInfo, 'name' | 'workingDir'>) => {
    const result = await window.devhub.systemProcess.removeProcessTag({
      exe: process.name,
      cwd: process.workingDir,
    })
    if (result.removed > 0) {
      setTags(current => {
        const next = current.filter(item => item.key !== result.key)
        processTagSource = window.devhub.systemProcess
        cachedProcessTags = next
        return next
      })
    }
    return result
  }, [])

  return { tags, loading, getTag, setTag, removeTag, reloadTags }
}
