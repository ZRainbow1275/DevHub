import { useLayoutEffect } from 'react'

const owners = new Set<() => boolean>()

export function retainWorkbench(read: () => boolean = () => true): () => void {
  owners.add(read)
  return () => { owners.delete(read) }
}

export function useWorkbenchRetention(blocked: boolean): void {
  useLayoutEffect(() => blocked ? retainWorkbench() : undefined, [blocked])
}

export function canReleaseWorkbench(): boolean {
  for (const retain of owners) if (retain()) return false
  return true
}
