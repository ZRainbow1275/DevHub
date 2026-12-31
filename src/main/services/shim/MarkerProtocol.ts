import { z } from 'zod'
import { codexMarkerSchema, type CodexMarker } from '@shared/schemas/r8-runtime'

export const MARKER_PREFIX = 'DEVHUB::MARKER::'
export const MARKER_VERSION = 1

const markerFieldSchema = z.enum(['PHASE', 'PROGRESS', 'TOKENS', 'TOOL', 'ERROR', 'DONE', 'HEARTBEAT'])
type MarkerField = z.infer<typeof markerFieldSchema>

// source: 0602 code-review finding #8 — when a marker body carries MULTIPLE recognized field segments
// (e.g. a terminal `DONE` followed by a later `PROGRESS`), the old loop kept only the LAST one, silently
// dropping the more important terminal/error signal. Resolve multi-field markers DETERMINISTICALLY by
// preferring the terminal field in priority order DONE > ERROR > PHASE > PROGRESS > TOKENS > TOOL >
// HEARTBEAT, so a terminal DONE/ERROR can never be masked by a trailing progress field.
const FIELD_PRIORITY: readonly MarkerField[] = ['DONE', 'ERROR', 'PHASE', 'PROGRESS', 'TOKENS', 'TOOL', 'HEARTBEAT']

export function parseCodexMarkerLine(line: string, observedAt: number): CodexMarker | null {
  if (!line.startsWith(MARKER_PREFIX)) return null
  const body = line.slice(MARKER_PREFIX.length)
  const parts = body.split('::')
  let version: number | null = null
  const fields = new Map<MarkerField, string>()

  for (const part of parts) {
    const separator = part.indexOf('=')
    if (separator <= 0) return null
    const key = part.slice(0, separator).trim()
    const rawValue = part.slice(separator + 1).trim()
    if (key === 'v') {
      version = Number(rawValue)
      continue
    }
    const parsedField = markerFieldSchema.safeParse(key)
    if (parsedField.success) {
      // First occurrence of a given field wins (a repeated field is not an upgrade); cross-field
      // priority is resolved below, not by insertion order.
      if (!fields.has(parsedField.data)) fields.set(parsedField.data, rawValue)
      continue
    }
    return null
  }

  if (version !== MARKER_VERSION || fields.size === 0) return null

  const field = FIELD_PRIORITY.find(candidate => fields.has(candidate)) ?? null
  if (field === null) return null
  const value = fields.get(field)
  if (value === undefined) return null
  return codexMarkerSchema.parse({ version, field, value, ts: observedAt })
}

export function formatCodexMarker(marker: CodexMarker): string {
  return `${MARKER_PREFIX}v=${marker.version}::${marker.field}=${marker.value}`
}
