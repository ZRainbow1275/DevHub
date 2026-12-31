import path from 'path'
import fs from 'fs'
import os from 'os'

export const MAX_PROJECT_CONFIG_BYTES = 1_048_576

// Default allowed root directories
const DEFAULT_ALLOWED_ROOTS = [
  os.homedir(),
  path.join(os.homedir(), 'Documents'),
  path.join(os.homedir(), 'Desktop'),
  'C:\\Projects',
  'D:\\Projects',
  'D:\\Desktop'
]

function pathForComparison(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isPathWithinRoot(candidate: string, root: string): boolean {
  const relative = path.relative(pathForComparison(root), pathForComparison(candidate))
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

/**
 * Validate that a path is safe and within allowed directories
 */
export function validatePath(
  inputPath: string,
  additionalAllowedPaths: string[] = []
): { valid: boolean; error?: string; normalized?: string } {
  try {
    // Resolve the path to absolute
    const normalized = path.resolve(inputPath)

    // Check for path traversal attempts
    if (normalized.includes('..')) {
      return { valid: false, error: 'Path traversal not allowed' }
    }

    // Check for suspicious characters
    const suspiciousPatterns = [
      /[<>"|?*]/,  // Invalid Windows characters
      /\0/,         // Null byte
      /;/,          // Command separator
      /\$/,         // Variable expansion
      /`/           // Command substitution
    ]

    for (const pattern of suspiciousPatterns) {
      if (pattern.test(normalized)) {
        return { valid: false, error: 'Path contains invalid characters' }
      }
    }

    // Check if path exists
    if (!fs.existsSync(normalized)) {
      return { valid: false, error: 'Path does not exist' }
    }

    // Check if it's a directory
    const stats = fs.statSync(normalized)
    if (!stats.isDirectory()) {
      return { valid: false, error: 'Path is not a directory' }
    }

    // Combine default and additional allowed paths
    const allAllowedPaths = [...DEFAULT_ALLOWED_ROOTS, ...additionalAllowedPaths]

    // Check if path is within allowed roots
    const isAllowed = allAllowedPaths.some((root) => isPathWithinRoot(normalized, root))

    if (!isAllowed) {
      return {
        valid: false,
        error: 'Path is not within allowed directories. Add it to allowed paths in settings.'
      }
    }

    // Detect symlinks pointing outside allowed paths. A path that cannot be
    // canonicalized is not safe enough to cross the main-process boundary.
    try {
      const realPath = fs.realpathSync(normalized)
      const isRealAllowed = allAllowedPaths.some((root) => {
        try {
          return isPathWithinRoot(realPath, fs.realpathSync(path.resolve(root)))
        } catch {
          return false
        }
      })
      if (!isRealAllowed) {
        return { valid: false, error: 'Symlink target outside allowed paths' }
      }
    } catch {
      return { valid: false, error: 'Path could not be resolved safely' }
    }

    return { valid: true, normalized }
  } catch {
    return { valid: false, error: 'Invalid path format' }
  }
}

/**
 * Validate that a script name is safe
 */
export function validateScriptName(scriptName: string): boolean {
  // Only allow alphanumeric, dash, underscore, colon
  const validPattern = /^[a-zA-Z0-9_.:-]+$/
  return validPattern.test(scriptName)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null
    && typeof value === 'object'
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function parsePackageMetadata(value: unknown, fallbackName: string): { name: string; scripts: string[] } | null {
  if (!isPlainRecord(value)) return null
  const rawName = value.name
  const name = rawName === undefined ? fallbackName : typeof rawName === 'string' ? rawName.trim() : ''
  if (!name || name.length > 200 || name.includes('\0')) return null

  if (value.scripts === undefined) return { name, scripts: [] }
  if (!isPlainRecord(value.scripts)) return null
  const entries = Object.entries(value.scripts)
  if (entries.length > 128 || entries.some(([script, command]) => (
    script.length > 128
    || !validateScriptName(script)
    || typeof command !== 'string'
    || command.length > 16_384
    || command.includes('\0')
  ))) return null
  return { name, scripts: entries.map(([script]) => script) }
}

const RESTRICTED_RENDERER_NETWORK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:'])
const ALLOWED_RENDERER_NETWORK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Renderer traffic is local-only. Explicit main-process integrations (for
 * example webhooks or user-launched CLIs) do not pass through this boundary.
 */
export function isAllowedRendererRequestUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return !RESTRICTED_RENDERER_NETWORK_PROTOCOLS.has(url.protocol) ||
      ALLOWED_RENDERER_NETWORK_HOSTS.has(url.hostname.toLowerCase())
  } catch {
    return false
  }
}

/**
 * Parse package.json and extract available scripts.
 * Kept for backward compatibility. Use parseProjectConfig for multi-type support.
 */
export function parsePackageJson(projectPath: string): {
  valid: boolean
  name?: string
  scripts?: string[]
  projectType?: import('@shared/types').ProjectType
  error?: string
} {
  return parseProjectConfig(projectPath)
}

/**
 * Parse project configuration files and extract metadata.
 * Supports multi-ecosystem project detection (npm, pnpm, yarn, Rust, Go, Python, Java).
 * Uses synchronous fs for IPC handler compatibility.
 */
export function parseProjectConfig(projectPath: string): {
  valid: boolean
  name?: string
  scripts?: string[]
  projectType?: import('@shared/types').ProjectType
  error?: string
} {
  // Check for package.json (npm/pnpm/yarn)
  const pkgPath = path.join(projectPath, 'package.json')
  if (fs.existsSync(pkgPath)) {
    try {
      if (fs.statSync(pkgPath).size > MAX_PROJECT_CONFIG_BYTES) {
        return { valid: false, error: 'package.json exceeds the supported size limit' }
      }
      const content = fs.readFileSync(pkgPath, 'utf-8')
      const metadata = parsePackageMetadata(JSON.parse(content) as unknown, path.basename(projectPath))
      if (!metadata) return { valid: false, error: 'Invalid package.json project metadata' }

      // Determine specific package manager
      let projectType: import('@shared/types').ProjectType = 'npm'
      if (fs.existsSync(path.join(projectPath, 'pnpm-lock.yaml'))) {
        projectType = 'pnpm'
      } else if (fs.existsSync(path.join(projectPath, 'yarn.lock'))) {
        projectType = 'yarn'
      }

      return { valid: true, ...metadata, projectType }
    } catch {
      return { valid: false, error: 'Failed to parse package.json' }
    }
  }

  // Check for Cargo.toml (Rust)
  if (fs.existsSync(path.join(projectPath, 'Cargo.toml'))) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: ['run', 'build', 'test', 'check', 'clippy'],
      projectType: 'rust'
    }
  }

  // Check for go.mod (Go)
  const goModPath = path.join(projectPath, 'go.mod')
  if (fs.existsSync(goModPath)) {
    try {
      if (fs.statSync(goModPath).size > MAX_PROJECT_CONFIG_BYTES) {
        return { valid: false, error: 'go.mod exceeds the supported size limit' }
      }
      const content = fs.readFileSync(goModPath, 'utf-8')
      const moduleMatch = content.match(/^module\s+(\S+)/m)
      const moduleName = moduleMatch ? moduleMatch[1] : path.basename(projectPath)
      const name = moduleName.includes('/') ? moduleName.split('/').pop()! : moduleName
      return {
        valid: true,
        name,
        scripts: ['run', 'build', 'test', 'vet'],
        projectType: 'go'
      }
    } catch {
      return {
        valid: true,
        name: path.basename(projectPath),
        scripts: ['run', 'build', 'test', 'vet'],
        projectType: 'go'
      }
    }
  }

  // Check for pom.xml (Maven)
  if (fs.existsSync(path.join(projectPath, 'pom.xml'))) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: ['compile', 'package', 'test', 'clean', 'install'],
      projectType: 'java-maven'
    }
  }

  // Check for build.gradle / build.gradle.kts (Gradle)
  if (fs.existsSync(path.join(projectPath, 'build.gradle')) ||
      fs.existsSync(path.join(projectPath, 'build.gradle.kts'))) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: ['build', 'run', 'test', 'clean', 'assemble'],
      projectType: 'java-gradle'
    }
  }

  // Check for pyproject.toml (Poetry)
  if (fs.existsSync(path.join(projectPath, 'pyproject.toml'))) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: ['run', 'install', 'build', 'test'],
      projectType: 'poetry'
    }
  }

  // Check for environment.yml / environment.yaml (Conda)
  if (fs.existsSync(path.join(projectPath, 'environment.yml')) ||
      fs.existsSync(path.join(projectPath, 'environment.yaml'))) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: ['create', 'activate', 'install'],
      projectType: 'conda'
    }
  }

  // Check for Python venv projects — unified detection using consistent markers
  const hasRequirementsTxt = fs.existsSync(path.join(projectPath, 'requirements.txt'))
  const hasSetupPy = fs.existsSync(path.join(projectPath, 'setup.py'))
  const hasVenvDir = fs.existsSync(path.join(projectPath, 'venv')) ||
    fs.existsSync(path.join(projectPath, '.venv'))

  if (hasRequirementsTxt || hasSetupPy) {
    return {
      valid: true,
      name: path.basename(projectPath),
      scripts: hasVenvDir
        ? ['activate', 'install', 'run', 'test']
        : ['install', 'run', 'test'],
      projectType: 'venv'
    }
  }

  return { valid: false, error: 'No recognized project configuration found' }
}

/**
 * Sanitize a string for safe display
 */
export function sanitizeForDisplay(input: string): string {
  return input
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;')
}
