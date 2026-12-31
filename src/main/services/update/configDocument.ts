import * as TOML from '@iarna/toml'
import { UpdateError, record } from './common'

// Blank comments rather than deleting them: original offsets remain usable for selected-entry edits.
export function jsonWithoutComments(input: string): string {
  const chars = input.split('')
  let quoted = false
  for (let i = 0; i < chars.length; i++) {
    if (quoted) { if (chars[i] === '\\') i++; else if (chars[i] === '"') quoted = false; continue }
    if (chars[i] === '"') { quoted = true; continue }
    if (chars[i] === '/' && chars[i + 1] === '/') {
      while (i < chars.length && chars[i] !== '\n' && chars[i] !== '\r') chars[i++] = ' '
      i--
    } else if (chars[i] === '/' && chars[i + 1] === '*') {
      chars[i++] = ' '; chars[i] = ' '
      while (++i < chars.length && !(chars[i] === '*' && chars[i + 1] === '/')) if (!/[\r\n]/.test(chars[i])) chars[i] = ' '
      if (i >= chars.length) throw new UpdateError('parse-error')
      chars[i++] = ' '; chars[i] = ' '
    }
  }
  return chars.join('')
}
export function parseConfig(input: string, format: 'toml' | 'json'): Record<string, unknown> {
  try { return record(format === 'toml' ? TOML.parse(input) : JSON.parse(jsonWithoutComments(input))) }
  catch { throw new UpdateError('parse-error') }
}

type Span = { start: number; end: number }
function jsonSpans(original: string): Map<string, Span> {
  const input = jsonWithoutComments(original)
  const spans = new Map<string, Span>()
  let pos = 0
  const skip = (): void => { while (/\s/.test(input[pos] ?? '') && pos < input.length) pos++ }
  function stringEnd(): void { pos++; while (pos < input.length) { if (input[pos++] === '"') return; if (input[pos - 1] === '\\') pos++ } }
  function value(keys: string[]): void {
    skip(); const start = pos
    if (input[pos] === '{') {
      pos++; skip()
      while (input[pos] !== '}') {
        const keyStart = pos; stringEnd(); const key: unknown = JSON.parse(input.slice(keyStart, pos))
        skip(); pos++; value([...keys, String(key)]); skip()
        if (input[pos] === ',') { pos++; skip() } else break
      }
      pos++
    } else if (input[pos] === '[') {
      pos++; skip(); let index = 0
      while (input[pos] !== ']') { value([...keys, String(index++)]); skip(); if (input[pos] === ',') { pos++; skip() } else break }
      pos++
    } else if (input[pos] === '"') stringEnd()
    else while (pos < input.length && !/[\s,}\]]/.test(input[pos])) pos++
    spans.set(JSON.stringify(keys), { start, end: pos })
  }
  parseConfig(original, 'json'); value([])
  return spans
}
function comments(input: string): string {
  const blank = jsonWithoutComments(input)
  let result = ''
  for (let i = 0; i < input.length; i++) {
    if (blank[i] !== input[i]) {
      const start = i
      while (i < input.length && (blank[i] !== input[i] || /\s/.test(input[i]))) i++
      result += `${input.slice(start, i)}\n`; i--
    }
  }
  return result
}
function withoutEntry(document: Record<string, unknown>, keys: string[]): string {
  const clone: Record<string, unknown> = structuredClone(document)
  let parent = clone
  for (const key of keys.slice(0, -1)) parent = record(parent[key])
  delete parent[keys[keys.length - 1]]
  return JSON.stringify(clone)
}
export function patchJsonValue(input: string, locator: string[], value: string): string {
  const original = parseConfig(input, 'json')
  const span = jsonSpans(input).get(JSON.stringify(locator))
  if (!span) throw new UpdateError('external-update-required')
  const output = input.slice(0, span.start) + comments(input.slice(span.start, span.end)) + JSON.stringify(value) + input.slice(span.end)
  if (withoutEntry(original, locator) !== withoutEntry(parseConfig(output, 'json'), locator)) throw new UpdateError('revision-conflict')
  return output
}
export function patchMcpConfig(input: string, format: 'json' | 'toml', locator: string[], command: string, args: string[]): string {
  const original = parseConfig(input, format)
  let output = input
  if (format === 'json') {
    const spans = jsonSpans(input)
    const edits = [['command', command], ['args', args]].map(([key, value]) => {
      const span = spans.get(JSON.stringify([...locator, key]))
      if (!span) throw new UpdateError('external-update-required')
      return { ...span, value: comments(input.slice(span.start, span.end)) + JSON.stringify(value) }
    }).sort((a, b) => b.start - a.start)
    for (const edit of edits) output = output.slice(0, edit.start) + edit.value + output.slice(edit.end)
  } else {
    // Only standard explicit MCP tables are writable. Inline/dotted variants stay visible, externally editable.
    const lines = input.split(/(?<=\n)/)
    let offset = 0; let inTable = false
    const spans = new Map<string, Span>()
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]
      if (/^\s*\[/.test(line)) {
        try { const probe = TOML.parse(line.trim() + '\n'); inTable = Object.hasOwn(record(record(probe).mcp_servers), locator[1]) && Object.keys(record(record(record(probe).mcp_servers)[locator[1]])).length === 0 }
        catch { inTable = false }
      } else if (inTable) {
        const match = line.match(/^\s*(command|args)\s*=\s*/)
        if (match) {
          const start = offset + match[0].length
          let end = offset + line.length
          let value = input.slice(start, end)
          while (index + 1 < lines.length) {
            try { TOML.parse(`value=${value}`); break } catch { index++; end += lines[index].length; value = input.slice(start, end) }
          }
          try { TOML.parse(`value=${value}`) } catch { throw new UpdateError('parse-error') }
          spans.set(match[1], { start, end })
          offset = end; continue
        }
      }
      offset += line.length
    }
    const edits = [['command', command], ['args', args]].map(([key, value]) => {
      const span = spans.get(String(key)); if (!span) throw new UpdateError('external-update-required')
      const old = input.slice(span.start, span.end)
      // Retain every TOML comment outside strings; put them after the updated value, on their own lines.
      const commentLines: string[] = []
      let quoted: string | null = null
      for (let i = 0; i < old.length; i++) {
        if (quoted) { if (old[i] === '\\' && quoted === '"') i++; else if (old[i] === quoted) quoted = null }
        else if (old[i] === '"' || old[i] === "'") quoted = old[i]
        else if (old[i] === '#') { const start = i; while (i < old.length && !/[\r\n]/.test(old[i])) i++; commentLines.push(old.slice(start, i)) }
      }
      return { ...span, value: `${JSON.stringify(value)}${commentLines.length ? ` ${commentLines[0]}\n${commentLines.slice(1).join('\n')}` : ''}${input.includes('\r\n') ? '\r\n' : '\n'}` }
    }).sort((a, b) => b.start - a.start)
    for (const edit of edits) output = output.slice(0, edit.start) + edit.value + output.slice(edit.end)
  }
  const updated = parseConfig(output, format)
  if (withoutEntry(original, locator) !== withoutEntry(updated, locator)) throw new UpdateError('revision-conflict')
  let selected = updated
  for (const key of locator) selected = record(selected[key])
  if (selected.command !== command || JSON.stringify(selected.args) !== JSON.stringify(args)) throw new UpdateError('parse-error')
  return output
}
