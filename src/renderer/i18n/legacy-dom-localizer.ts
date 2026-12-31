import type { i18n as I18nInstance } from 'i18next'

const LEGACY_ATTRIBUTE_NAMES = ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'] as const

interface LegacyTranslationState {
  original: string
  translated: string
}

const textNodeTranslations = new WeakMap<Text, LegacyTranslationState>()
const LEGACY_HASH_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_'

function encodeLegacyHash(value: number): string {
  let remaining = value >>> 0
  let encoded = ''
  for (let index = 0; index < 6; index += 1) {
    encoded = LEGACY_HASH_ALPHABET[remaining % 64] + encoded
    remaining = Math.floor(remaining / 64)
  }
  return encoded
}

function hashLegacyText(text: string): string {
  let hash = 0x811c9dc5
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  // Six base64url characters preserve the full 32-bit FNV-1a value while
  // keeping the production translation bundle below its strict size budget.
  return encodeLegacyHash(hash)
}

export function legacyTranslationKey(text: string): string {
  return `legacy.${hashLegacyText(text)}`
}

function legacyResource(instance: I18nInstance, text: string): string | null {
  const language = instance.resolvedLanguage ?? instance.language
  const resource: unknown = instance.getResource(language, 'translation', legacyTranslationKey(text))
  return typeof resource === 'string' ? resource : null
}

function splitWhitespace(value: string): { leading: string; core: string; trailing: string } {
  const match = value.match(/^(\s*)([\s\S]*?)(\s*)$/)
  if (!match) return { leading: '', core: value, trailing: '' }
  return { leading: match[1] ?? '', core: match[2] ?? '', trailing: match[3] ?? '' }
}

export function translateLegacyText(instance: I18nInstance, value: string): string {
  const { leading, core, trailing } = splitWhitespace(value)
  if (!core) return value
  const resolved = legacyResource(instance, core) ?? core
  return `${leading}${resolved}${trailing}`
}

function translateTextNode(instance: I18nInstance, node: Text): void {
  const current = node.nodeValue ?? ''
  const previous = textNodeTranslations.get(node)
  let original = previous?.original ?? current
  if (previous && current !== previous.original && current !== previous.translated) {
    if (legacyResource(instance, splitWhitespace(current).core) === null) {
      textNodeTranslations.delete(node)
      return
    }
    original = current
  }
  if (!previous && legacyResource(instance, splitWhitespace(original).core) === null) return
  const translated = translateLegacyText(instance, original)
  textNodeTranslations.set(node, { original, translated })
  if (node.nodeValue !== translated) node.nodeValue = translated
}

function translateElementAttributes(instance: I18nInstance, element: Element): void {
  for (const attrName of LEGACY_ATTRIBUTE_NAMES) {
    const originalAttrName = `data-devhub-i18n-original-${attrName}`
    const translatedAttrName = `data-devhub-i18n-translated-${attrName}`
    const current = element.getAttribute(attrName)
    const previousOriginal = element.getAttribute(originalAttrName)
    const previousTranslated = element.getAttribute(translatedAttrName)
    let original = previousOriginal ?? current
    if (previousOriginal && current && current !== previousOriginal && current !== previousTranslated) {
      if (legacyResource(instance, splitWhitespace(current).core) === null) {
        element.removeAttribute(originalAttrName)
        element.removeAttribute(translatedAttrName)
        continue
      }
      original = current
      element.setAttribute(originalAttrName, current)
    }
    if (!original) continue
    if (!previousOriginal && legacyResource(instance, splitWhitespace(original).core) === null) continue
    if (!element.hasAttribute(originalAttrName)) element.setAttribute(originalAttrName, original)
    const translated = translateLegacyText(instance, original)
    element.setAttribute(translatedAttrName, translated)
    if (element.getAttribute(attrName) !== translated) element.setAttribute(attrName, translated)
  }
}

export function applyLegacyDomTranslations(instance: I18nInstance, root: ParentNode = document.body): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    translateTextNode(instance, node as Text)
    node = walker.nextNode()
  }

  if (root instanceof Element) translateElementAttributes(instance, root)
  root.querySelectorAll?.('*').forEach(element => translateElementAttributes(instance, element))
}

export function installLegacyDomLocalizer(instance: I18nInstance): () => void {
  if (typeof document === 'undefined' || !document.body) return () => undefined

  let pending = false
  let pendingFullApply = false
  const pendingRoots = new Set<Node>()
  const queueRoot = (node: Node) => {
    if (!node.isConnected) return
    for (const root of pendingRoots) {
      if (root === node || root.contains(node)) return
      if (node.contains(root)) pendingRoots.delete(root)
    }
    pendingRoots.add(node)
  }
  const scheduleApply = (full = false) => {
    pendingFullApply ||= full
    if (pending) return
    pending = true
    window.requestAnimationFrame(() => {
      pending = false
      if (pendingFullApply) {
        pendingFullApply = false
        pendingRoots.clear()
        applyLegacyDomTranslations(instance)
        return
      }
      const roots = [...pendingRoots]
      pendingRoots.clear()
      for (const root of roots) {
        if (root instanceof Text) translateTextNode(instance, root)
        else if (root instanceof Element) applyLegacyDomTranslations(instance, root)
      }
    })
  }

  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        queueRoot(record.target)
        continue
      }
      record.addedNodes.forEach(queueRoot)
    }
    scheduleApply()
  })
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: [...LEGACY_ATTRIBUTE_NAMES],
    childList: true,
    subtree: true,
  })
  const scheduleFullApply = () => scheduleApply(true)
  instance.on('languageChanged', scheduleFullApply)
  scheduleFullApply()

  return () => {
    observer.disconnect()
    instance.off('languageChanged', scheduleFullApply)
  }
}
