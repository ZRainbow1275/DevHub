import { useEffect, useMemo, useRef } from 'react'

type ShortcutModifier = 'alt' | 'ctrl' | 'meta' | 'shift'

export interface GlobalShortcutRegistration {
  id: string
  keys: string[]
  handler: (event: KeyboardEvent) => void
  allowInEditable?: boolean
  enabled?: boolean
  preventDefault?: boolean
  priority?: number
}

const MODIFIER_ORDER: ShortcutModifier[] = ['ctrl', 'meta', 'alt', 'shift']
const MODIFIER_ALIASES: Record<string, ShortcutModifier> = {
  alt: 'alt',
  cmd: 'meta',
  command: 'meta',
  control: 'ctrl',
  ctrl: 'ctrl',
  meta: 'meta',
  option: 'alt',
  shift: 'shift'
}

// A shortcut id has one active owner per renderer module instance. Multiple
// ProcessView surfaces can coexist (main + RIGHT drawer), so duplicate hooks
// register as prioritized fallbacks instead of installing duplicate command
// owners. Ties preserve the first-mounted owner until it unmounts.
const SHORTCUT_ID_OWNERS = new Map<string, Map<symbol, number>>()

function registerShortcutOwner(id: string, owner: symbol, priority: number): void {
  const owners = SHORTCUT_ID_OWNERS.get(id)
  if (owners) {
    owners.set(owner, priority)
    return
  }
  SHORTCUT_ID_OWNERS.set(id, new Map([[owner, priority]]))
}

function unregisterShortcutOwner(id: string, owner: symbol): void {
  const owners = SHORTCUT_ID_OWNERS.get(id)
  if (!owners) return
  owners.delete(owner)
  if (owners.size === 0) SHORTCUT_ID_OWNERS.delete(id)
}

function isShortcutOwner(id: string, owner: symbol): boolean {
  const owners = SHORTCUT_ID_OWNERS.get(id)
  if (!owners) return false
  let winner: symbol | undefined
  let highestPriority = Number.NEGATIVE_INFINITY
  for (const [candidate, priority] of owners) {
    if (priority > highestPriority) {
      winner = candidate
      highestPriority = priority
    }
  }
  return winner === owner
}

function normalizeKeyToken(value: string): string {
  const key = value.trim().toLowerCase()
  if (key === ' ') return 'space'
  if (key === 'esc') return 'escape'
  return key
}

export function normalizeGlobalShortcut(shortcut: string): string {
  const parts = shortcut.split('+').map(part => part.trim()).filter(Boolean)
  const modifiers = new Set<ShortcutModifier>()
  let key = ''

  for (const part of parts) {
    const normalized = normalizeKeyToken(part)
    const modifier = MODIFIER_ALIASES[normalized]
    if (modifier) {
      modifiers.add(modifier)
    } else {
      key = normalized
    }
  }

  if (!key) throw new Error(`E_SHORTCUT_INVALID:${shortcut}`)
  return [...MODIFIER_ORDER.filter(modifier => modifiers.has(modifier)), key].join('+')
}

function normalizeKeyboardEvent(event: KeyboardEvent): string {
  const modifiers: ShortcutModifier[] = []
  if (event.ctrlKey) modifiers.push('ctrl')
  if (event.metaKey) modifiers.push('meta')
  if (event.altKey) modifiers.push('alt')
  if (event.shiftKey) modifiers.push('shift')
  return [...modifiers, normalizeKeyToken(event.key)].join('+')
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]') !== null
}

export function useGlobalShortcuts(registrations: GlobalShortcutRegistration[]): void {
  const owner = useRef(Symbol('global-shortcut-owner')).current
  const activeShortcuts = useMemo(() => registrations
    .filter(registration => registration.enabled !== false)
    .flatMap(registration => registration.keys.map(key => ({
      normalizedKey: normalizeGlobalShortcut(key),
      registration
    }))), [registrations])

  const activeRegistrationOwners = useMemo(
    () => [...activeShortcuts.reduce((owners, shortcut) => {
      const { id, priority = 0 } = shortcut.registration
      owners.set(id, Math.max(owners.get(id) ?? Number.NEGATIVE_INFINITY, priority))
      return owners
    }, new Map<string, number>())],
    [activeShortcuts]
  )

  useEffect(() => {
    for (const [id, priority] of activeRegistrationOwners) registerShortcutOwner(id, owner, priority)
    const handleKeyDown = (event: KeyboardEvent) => {
      const normalizedEvent = normalizeKeyboardEvent(event)
      const match = activeShortcuts.find(shortcut => shortcut.normalizedKey === normalizedEvent)
      if (!match) return
      if (!isShortcutOwner(match.registration.id, owner)) return
      if (!match.registration.allowInEditable && isEditableShortcutTarget(event.target)) return
      if (match.registration.preventDefault !== false) event.preventDefault()
      match.registration.handler(event)
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      for (const [id] of activeRegistrationOwners) unregisterShortcutOwner(id, owner)
    }
  }, [activeRegistrationOwners, activeShortcuts, owner])
}
