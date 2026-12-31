import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import {
  currentProofWrapperTimeoutFiles,
  PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES
} from './r9-proof-wrapper-timeout-contract.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const CHECKED_CALLS = new Set(PROOF_WRAPPER_TIMEOUT_CHECKED_CALL_NAMES)

function timestampForFile() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function parseArguments(argv) {
  const reportIndex = argv.indexOf('--report')
  const reportPath = reportIndex >= 0 && argv[reportIndex + 1] && !argv[reportIndex + 1].startsWith('--')
    ? resolve(process.cwd(), argv[reportIndex + 1])
    : null
  return { reportPath }
}

function verifyScriptFiles() {
  return currentProofWrapperTimeoutFiles(rootDir).map(filePath => join(rootDir, filePath))
}

function callName(expression) {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return null
}

function hasTimeoutProperty(optionsNode) {
  if (!optionsNode || !ts.isObjectLiteralExpression(optionsNode)) return false
  return optionsNode.properties.some(property => {
    if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) return false
    const name = property.name
    if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
      return name.text === 'timeout'
    }
    return false
  })
}

function optionsArgumentForCall(name, args) {
  if (name === 'execSync') return args[1] ?? null
  if (name === 'execFileSync' || name === 'spawnSync') return args[2] ?? null
  return null
}

function lineFor(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
}

function excerpt(sourceFile, node) {
  return node.getText(sourceFile).replace(/\s+/g, ' ').slice(0, 240)
}

function scanFile(filePath) {
  const sourceText = readFileSync(filePath, 'utf8')
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const calls = []
  const violations = []

  function visit(node) {
    if (ts.isCallExpression(node)) {
      const name = callName(node.expression)
      if (name && CHECKED_CALLS.has(name)) {
        const optionsNode = optionsArgumentForCall(name, node.arguments)
        const hasTimeout = hasTimeoutProperty(optionsNode)
        const call = {
          file: relative(rootDir, filePath).replace(/\\/g, '/'),
          line: lineFor(sourceFile, node),
          name,
          hasTimeout,
          excerpt: excerpt(sourceFile, node)
        }
        calls.push(call)
        if (!hasTimeout) {
          violations.push({
            ...call,
            reason: `${name} must pass an options object with a timeout property`
          })
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return { calls, violations }
}

const args = parseArguments(process.argv.slice(2))
const reportDir = join(rootDir, 'artifacts', 'proof-wrapper-timeouts')
mkdirSync(reportDir, { recursive: true })
const reportPath = args.reportPath ?? join(reportDir, `${timestampForFile()}-proof-wrapper-timeouts.json`)
const startedAt = Date.now()
const files = verifyScriptFiles()
const results = files.map(filePath => scanFile(filePath))
const calls = results.flatMap(result => result.calls)
const violations = results.flatMap(result => result.violations)
const assertions = {
  verifyScriptsFound: files.length > 0,
  subprocessCallsFound: calls.length > 0,
  allCheckedCallsHaveTimeout: violations.length === 0
}

const report = {
  schemaVersion: 'devhub-proof-wrapper-timeouts-v1',
  generatedAt: new Date().toISOString(),
  hostPlatform: process.platform,
  proofKind: 'proof-wrapper-timeout-guard',
  allPassed: Object.values(assertions).every(Boolean),
  durationMs: Date.now() - startedAt,
  checkedCallNames: Array.from(CHECKED_CALLS).sort(),
  checkedFileCount: files.length,
  checkedFiles: files.map(filePath => relative(rootDir, filePath).replace(/\\/g, '/')),
  checkedCallCount: calls.length,
  calls,
  violationCount: violations.length,
  violations,
  assertions,
  limitations: [
    'This guard scans verify-*.mjs wrapper scripts for spawnSync, execFileSync, and execSync calls that must be bounded.',
    'It intentionally does not flag async long-lived spawn() calls; those require explicit lifecycle supervision rather than Node spawn timeout.',
    'It does not run Electron, pnpm dev, visible Windows Terminal benches, or network captures.'
  ]
}

writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')

if (!report.allPassed) {
  console.error(`[DevHub][ProofWrapperTimeouts] Proof failed: ${reportPath}`)
  for (const violation of violations) {
    console.error(`- ${violation.file}:${violation.line} ${violation.reason}`)
  }
  process.exit(1)
}

console.log(`[DevHub][ProofWrapperTimeouts] Proof complete: ${reportPath}`)
