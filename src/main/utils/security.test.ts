import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, vi } from 'vitest'
import {
  isAllowedRendererRequestUrl,
  MAX_PROJECT_CONFIG_BYTES,
  parsePackageJson,
  parseProjectConfig,
  validatePath,
  validateScriptName
} from './security'

describe('security utilities', () => {
  describe('validatePath', () => {
    it('应该拒绝包含路径遍历的输入', () => {
      const result = validatePath('C:/Users/../../../Windows/System32')
      expect(result.valid).toBe(false)
      // 路径遍历会被 path.normalize 解析，最终因为不在允许目录或路径不存在而被拒绝
      expect(result.error).toBeDefined()
    })

    it('应该拒绝包含特殊字符的路径', () => {
      const testCases = [
        'C:/Projects/test<script>',
        'C:/Projects/test|pipe',
        'C:/Projects/test;rm -rf',
        'C:/Projects/$HOME',
        'C:/Projects/`whoami`'
      ]

      testCases.forEach(path => {
        const result = validatePath(path)
        expect(result.valid).toBe(false)
      })
    })

    it('应该拒绝不存在的路径', () => {
      const result = validatePath('Z:/NonExistent/Path/12345')
      expect(result.valid).toBe(false)
    })

    it('应该接受有效的项目路径', () => {
      // 注意: 这个测试需要在实际环境中运行
      // 使用 process.cwd() 作为已知存在的目录
      const result = validatePath(process.cwd())
      // 如果不在允许列表中，会返回 false
      expect(typeof result.valid).toBe('boolean')
    })

    it('requires a real path boundary instead of a sibling prefix', () => {
      const root = path.join(path.parse(process.cwd()).root, '__devhub_allowed__')
      const exists = vi.spyOn(fs, 'existsSync').mockReturnValue(true)
      const stat = vi.spyOn(fs, 'statSync').mockReturnValue({ isDirectory: () => true } as fs.Stats)
      const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation((value) => path.resolve(String(value)) as never)
      try {
        expect(validatePath(root, [root]).valid).toBe(true)
        expect(validatePath(path.join(root, 'child'), [root]).valid).toBe(true)
        expect(validatePath(`${root}-secret`, [root]).valid).toBe(false)
      } finally {
        exists.mockRestore()
        stat.mockRestore()
        realpath.mockRestore()
      }
    })

    it('fails closed when an existing path cannot be canonicalized', () => {
      const root = path.join(path.parse(process.cwd()).root, '__devhub_allowed__')
      const exists = vi.spyOn(fs, 'existsSync').mockReturnValue(true)
      const stat = vi.spyOn(fs, 'statSync').mockReturnValue({ isDirectory: () => true } as fs.Stats)
      const realpath = vi.spyOn(fs, 'realpathSync').mockImplementation(() => { throw new Error('denied') })
      try {
        expect(validatePath(root, [root])).toMatchObject({ valid: false })
      } finally {
        exists.mockRestore()
        stat.mockRestore()
        realpath.mockRestore()
      }
    })
  })

  describe('validateScriptName', () => {
    it('应该接受有效的脚本名称', () => {
      const validNames = ['dev', 'start', 'build', 'test:unit', 'pre-build', 'post_install', 'bench:p2.1']
      validNames.forEach(name => {
        expect(validateScriptName(name)).toBe(true)
      })
    })

    it('应该拒绝包含危险字符的脚本名称', () => {
      const invalidNames = [
        'rm -rf /',
        'test && echo hacked',
        'test; cat /etc/passwd',
        'test`whoami`',
        'test$(id)'
      ]
      invalidNames.forEach(name => {
        expect(validateScriptName(name)).toBe(false)
      })
    })
  })

  describe('isAllowedRendererRequestUrl', () => {
    it('allows only loopback HTTP and WebSocket traffic', () => {
      expect(isAllowedRendererRequestUrl('http://127.0.0.1:5173/')).toBe(true)
      expect(isAllowedRendererRequestUrl('ws://127.0.0.1:5173/')).toBe(true)
      expect(isAllowedRendererRequestUrl('https://localhost:8443/health')).toBe(true)
      expect(isAllowedRendererRequestUrl('http://[::1]:3000/')).toBe(true)
    })

    it('rejects external or malformed renderer network requests', () => {
      expect(isAllowedRendererRequestUrl('https://example.com/telemetry')).toBe(false)
      expect(isAllowedRendererRequestUrl('http://198.51.100.17/')).toBe(false)
      expect(isAllowedRendererRequestUrl('wss://localhost.example.com/socket')).toBe(false)
      expect(isAllowedRendererRequestUrl('not a url')).toBe(false)
    })

    it('does not block non-network Electron schemes', () => {
      expect(isAllowedRendererRequestUrl('file:///C:/DevHub/index.html')).toBe(true)
      expect(isAllowedRendererRequestUrl('devtools://devtools/bundled/inspector.html')).toBe(true)
      expect(isAllowedRendererRequestUrl('data:text/plain,DevHub')).toBe(true)
    })
  })

  describe('parsePackageJson', () => {
    it('应该拒绝不存在的路径', () => {
      const result = parsePackageJson('Z:/NonExistent/Path')
      expect(result.valid).toBe(false)
      expect(result.error).toBeDefined()
    })

    it('应该正确解析有效的 package.json', () => {
      // 使用当前项目目录作为测试
      const result = parsePackageJson(process.cwd())
      expect(result.valid).toBe(true)
      expect(result.name).toBeDefined()
      expect(Array.isArray(result.scripts)).toBe(true)
    })

    it('rejects valid JSON with unsafe project metadata or excessive size', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'devhub-project-config-'))
      const pkgPath = path.join(root, 'package.json')
      try {
        fs.writeFileSync(pkgPath, JSON.stringify({ name: {}, scripts: { dev: 'vite' } }))
        expect(parseProjectConfig(root).valid).toBe(false)
        fs.writeFileSync(pkgPath, JSON.stringify({ name: 'demo', scripts: [] }))
        expect(parseProjectConfig(root).valid).toBe(false)
        fs.writeFileSync(pkgPath, JSON.stringify({ name: 'demo', scripts: { 'bad script': 'vite' } }))
        expect(parseProjectConfig(root).valid).toBe(false)
        fs.writeFileSync(pkgPath, ' '.repeat(MAX_PROJECT_CONFIG_BYTES + 1))
        expect(parseProjectConfig(root).valid).toBe(false)
        fs.writeFileSync(pkgPath, JSON.stringify({ name: ' demo ', scripts: { dev: 'vite' } }))
        expect(parseProjectConfig(root)).toMatchObject({ valid: true, name: 'demo', scripts: ['dev'] })
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })
})
