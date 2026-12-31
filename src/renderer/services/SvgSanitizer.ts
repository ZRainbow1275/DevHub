import DOMPurify from 'dompurify'
import { validateSanitizedSvgContent, type SvgValidationResult } from '@shared/theme-decorations'

export class SvgSanitizer {
  sanitize(content: string): SvgValidationResult {
    validateSanitizedSvgContent(content)
    // DOMPurify 3.4 strips a standalone SVG document element while sanitizing
    // its children. A disposable, explicitly allowed wrapper preserves the
    // user SVG root without enabling the HTML profile.
    const clean = DOMPurify.sanitize(`<div>${content}</div>`, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ['div'],
      FORBID_TAGS: ['script', 'style', 'foreignObject', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'href', 'xlink:href', 'src', 'style'],
      ALLOW_DATA_ATTR: false,
      RETURN_DOM: false
    })

    const template = document.createElement('template')
    template.innerHTML = clean
    if (template.content.children.length !== 1) {
      throw Object.assign(new Error('E_VALIDATION:不是合法 SVG'), { code: 'E_VALIDATION' })
    }

    const firstElement = template.content.firstElementChild
    const svgRoot = firstElement?.tagName.toLowerCase() === 'svg'
      ? firstElement
      : firstElement?.tagName.toLowerCase() === 'div' && firstElement.children.length === 1
        ? firstElement.firstElementChild
        : null
    if (svgRoot?.tagName.toLowerCase() !== 'svg') {
      throw Object.assign(new Error('E_VALIDATION:不是合法 SVG'), { code: 'E_VALIDATION' })
    }

    return validateSanitizedSvgContent(svgRoot.outerHTML)
  }
}

export const svgSanitizer = new SvgSanitizer()
