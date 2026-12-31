import fs from 'fs'
import path from 'path'
import ts from 'typescript'

const root = process.cwd()
const zhPath = path.join(root, 'src', 'renderer', 'i18n', 'zh-CN.json')
const enPath = path.join(root, 'src', 'renderer', 'i18n', 'en-US.json')
const rendererRoot = path.join(root, 'src', 'renderer')
// Fixed parent-task ceilings for the full renderer inventory, including dynamic
// Window/Process actions and the bounded legacy DOM bridge. Current headroom is
// reported from measured bundle bytes; do not describe these limits as a margin.
const maxZhBundleBytes = 128 * 1024
const maxEnBundleBytes = 136 * 1024
const sourceExtensions = new Set(['.ts', '.tsx'])
const ignoredDirs = new Set(['node_modules', 'dist', 'coverage', '.vite'])
const zhPattern = /[\u4e00-\u9fff]/
const testPathPattern = /(?:\.test\.|\.spec\.|\/fixtures\/)/
const legacyHashAlphabet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_'
const allowedEnglishHanValues = new Map([
  // Language names are intentionally self-identifying in the language picker.
  ['legacy.1JgvD4', '简体中文'],
])

function encodeLegacyHash(value) {
  let remaining = value >>> 0
  let encoded = ''
  for (let index = 0; index < 6; index += 1) {
    encoded = legacyHashAlphabet[remaining % 64] + encoded
    remaining = Math.floor(remaining / 64)
  }
  return encoded
}

function hashLegacyText(text) {
  let hash = 0x811c9dc5
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return encodeLegacyHash(hash)
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function flatten(value, prefix = '', output = []) {
  for (const [key, item] of Object.entries(value)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (typeof item === 'string') output.push(next)
    else if (item && typeof item === 'object' && !Array.isArray(item)) flatten(item, next, output)
  }
  return output
}

function flattenEntries(value, prefix = '', output = new Map()) {
  for (const [key, item] of Object.entries(value)) {
    const next = prefix ? `${prefix}.${key}` : key
    if (typeof item === 'string') output.set(next, item)
    else if (item && typeof item === 'object' && !Array.isArray(item)) flattenEntries(item, next, output)
  }
  return output
}

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) walk(path.join(dir, entry.name), files)
      continue
    }
    if (entry.isFile() && sourceExtensions.has(path.extname(entry.name))) files.push(path.join(dir, entry.name))
  }
  return files
}

function isTranslationFallback(node) {
  const parent = node.parent
  if (!parent || !ts.isCallExpression(parent) || parent.arguments.indexOf(node) < 1) return false
  const expression = parent.expression
  return (ts.isIdentifier(expression) && expression.text === 't')
    || (ts.isPropertyAccessExpression(expression) && expression.name.text === 't')
}

function collectProductionChineseStrings() {
  const values = new Set()
  const dynamicTemplates = []
  for (const file of walk(rendererRoot)) {
    const relativeFile = path.relative(root, file).replace(/\\/g, '/')
    if (testPathPattern.test(relativeFile)) continue
    const text = fs.readFileSync(file, 'utf8')
    if (!zhPattern.test(text)) continue
    const sourceFile = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    )
    const visit = node => {
      if (
        (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node))
        && !isTranslationFallback(node)
      ) {
        const value = node.text.trim()
        if (value && zhPattern.test(value) && !value.includes('TODO')) values.add(value)
      }
      if (ts.isTemplateExpression(node) && !isTranslationFallback(node)) {
        const source = node.getText(sourceFile)
        if (zhPattern.test(source) && !source.includes('TODO')) {
          const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
          dynamicTemplates.push({
            file: relativeFile,
            line: position.line + 1,
            source: source.replace(/\s+/g, ' ').slice(0, 240),
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  }
  return {
    values: [...values].sort((left, right) => left.localeCompare(right, 'zh-CN')),
    dynamicTemplates,
  }
}

function flattenStringValues(value, output = new Set()) {
  if (typeof value === 'string') output.add(value)
  else if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const item of Object.values(value)) flattenStringValues(item, output)
  }
  return output
}

const zh = readJson(zhPath)
const en = readJson(enPath)
// Measure the payload that the bundler emits, not source-formatting whitespace.
const zhBytes = Buffer.byteLength(JSON.stringify(zh), 'utf8')
const enBytes = Buffer.byteLength(JSON.stringify(en), 'utf8')
const zhSourceBytes = fs.statSync(zhPath).size
const enSourceBytes = fs.statSync(enPath).size
const zhKeys = flatten(zh).sort()
const nonLegacyZhKeys = zhKeys.filter(key => !key.startsWith('legacy.'))
const enKeys = new Set(flatten(en))
const missingInEn = nonLegacyZhKeys.filter(key => !enKeys.has(key))
const extraInEn = [...enKeys].filter(key => !key.startsWith('legacy.') && !nonLegacyZhKeys.includes(key)).sort()
const enCoverage = nonLegacyZhKeys.length === 0 ? 1 : (nonLegacyZhKeys.length - missingInEn.length) / nonLegacyZhKeys.length
const zhCoverage = zhKeys.length > 0 ? 1 : 0
const productionChineseInventory = collectProductionChineseStrings()
const productionChineseStrings = productionChineseInventory.values
const dynamicChineseTemplates = productionChineseInventory.dynamicTemplates
const legacyCatalog = flattenStringValues(zh.legacy ?? {})
const uncoveredLegacyStrings = productionChineseStrings.filter(text => !legacyCatalog.has(text))
const legacyCoverage = productionChineseStrings.length === 0
  ? 1
  : (productionChineseStrings.length - uncoveredLegacyStrings.length) / productionChineseStrings.length
const zhLegacyEntries = flattenEntries(zh.legacy ?? {}, 'legacy')
const enLegacyEntries = flattenEntries(en.legacy ?? {}, 'legacy')
const legacyMissingInEn = [...zhLegacyEntries.keys()].filter(key => !enLegacyEntries.has(key)).sort()
const legacyExtraInEn = [...enLegacyEntries.keys()].filter(key => !zhLegacyEntries.has(key)).sort()
const legacyUnexpectedHan = [...enLegacyEntries.entries()]
  .filter(([key, value]) => zhPattern.test(value) && allowedEnglishHanValues.get(key) !== value)
  .map(([key, value]) => ({ key, value }))
const legacyEmptyInEn = [...enLegacyEntries.entries()]
  .filter(([, value]) => value.trim().length === 0)
  .map(([key]) => key)
const legacyInvalidHashKeys = [...zhLegacyEntries.entries()]
  .filter(([key, value]) => key !== `legacy.${hashLegacyText(value)}`)
  .map(([key, value]) => ({
    actual: key,
    expected: `legacy.${hashLegacyText(value)}`,
    value,
  }))
const legacyEnCoverage = zhLegacyEntries.size === 0
  ? 1
  : (zhLegacyEntries.size - legacyMissingInEn.length) / zhLegacyEntries.size

const report = {
  zhKeys: zhKeys.length,
  nonLegacyZhKeys: nonLegacyZhKeys.length,
  zhBundleKb: Number((zhBytes / 1024).toFixed(2)),
  enBundleKb: Number((enBytes / 1024).toFixed(2)),
  bundleBudgetBytes: { zh: maxZhBundleBytes, en: maxEnBundleBytes },
  bundleHeadroomBytes: { zh: maxZhBundleBytes - zhBytes, en: maxEnBundleBytes - enBytes },
  zhSourceKb: Number((zhSourceBytes / 1024).toFixed(2)),
  enSourceKb: Number((enSourceBytes / 1024).toFixed(2)),
  zhCoverage,
  enCoverage: Number(enCoverage.toFixed(4)),
  missingInEn,
  extraInEn,
  productionChineseStrings: productionChineseStrings.length,
  legacyCatalogStrings: legacyCatalog.size,
  legacyCoverage: Number(legacyCoverage.toFixed(4)),
  uncoveredLegacyStrings: uncoveredLegacyStrings.slice(0, 250),
  dynamicChineseTemplates: dynamicChineseTemplates.length,
  dynamicChineseTemplateLocations: dynamicChineseTemplates.slice(0, 120),
  legacyZhKeys: zhLegacyEntries.size,
  legacyEnKeys: enLegacyEntries.size,
  legacyEnCoverage: Number(legacyEnCoverage.toFixed(4)),
  legacyMissingInEn: legacyMissingInEn.slice(0, 50),
  legacyExtraInEn: legacyExtraInEn.slice(0, 50),
  legacyUnexpectedHan: legacyUnexpectedHan.slice(0, 50),
  legacyEmptyInEn: legacyEmptyInEn.slice(0, 50),
  legacyInvalidHashKeys: legacyInvalidHashKeys.slice(0, 50),
}

console.log(JSON.stringify(report, null, 2))

if (zhBytes > maxZhBundleBytes) {
  console.error(`zh-CN bundle exceeds ${maxZhBundleBytes / 1024}KB: ${zhBytes} bytes`)
  process.exit(1)
}

if (enBytes > maxEnBundleBytes) {
  console.error(`en-US bundle exceeds ${maxEnBundleBytes / 1024}KB: ${enBytes} bytes`)
  process.exit(1)
}

if (zhCoverage < 0.95) {
  console.error(`zh-CN coverage below 95%: ${zhCoverage}`)
  process.exit(1)
}

if (enCoverage < 1 || extraInEn.length > 0) {
  console.error(`Semantic locale key parity failed: coverage=${enCoverage}, extra=${extraInEn.length}`)
  process.exit(1)
}

if (legacyCoverage < 1) {
  console.error(`Legacy zh-CN catalog coverage below 100%: ${legacyCoverage}`)
  process.exit(1)
}

if (dynamicChineseTemplates.length > 0) {
  console.error(`Unlocalized dynamic Chinese templates found: ${dynamicChineseTemplates.length}`)
  process.exit(1)
}

if (
  legacyEnCoverage < 1
  || legacyExtraInEn.length > 0
  || legacyUnexpectedHan.length > 0
  || legacyEmptyInEn.length > 0
  || legacyInvalidHashKeys.length > 0
) {
  console.error(
    `Legacy en-US coverage failed: coverage=${legacyEnCoverage}, extra=${legacyExtraInEn.length}, `
      + `unexpectedHan=${legacyUnexpectedHan.length}, empty=${legacyEmptyInEn.length}, `
      + `invalidHashKeys=${legacyInvalidHashKeys.length}`
  )
  process.exit(1)
}
