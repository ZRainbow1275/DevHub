import { afterEach, describe, expect, it } from 'vitest'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as os from 'node:os'
import * as http from 'node:http'
import { probeMcp } from './McpProbe'
import type { UpdateFetch } from './network'

// The repo's happy-dom setup replaces global fetch with a CORS browser client.
// This adapter uses actual Node HTTP sockets against the controlled fixture, not a mock response.
const fixtureFetch: UpdateFetch = (url, options = {}) => new Promise((resolve, reject) => {
  const request = http.request(url, { method: options.method, headers: options.headers as http.OutgoingHttpHeaders }, response => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { response.on('data', (bytes: Buffer) => controller.enqueue(bytes)); response.on('end', () => controller.close()); response.on('error', error => controller.error(error)) },
      cancel() { response.destroy() }
    })
    const headers = new Headers(); for (const [name, value] of Object.entries(response.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
    resolve(new Response(stream, { status: response.statusCode, headers }))
  })
  const abort = (): void => { request.destroy(new DOMException('cancelled', 'AbortError')) }
  options.signal?.addEventListener('abort', abort, { once: true })
  request.on('error', reject); request.on('close', () => options.signal?.removeEventListener('abort', abort))
  if (options.signal?.aborted) abort()
  request.end(typeof options.body === 'string' ? options.body : undefined)
})

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close() })
async function stdio(mode: string): Promise<{ script: string; log: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'devhub-mcp-probe-'))
  cleanup.push(() => fs.rm(root, { recursive: true, force: true }))
  const script = path.join(root, 'server.cjs'); const log = path.join(root, 'methods.jsonl')
  await fs.writeFile(script, `const fs=require('node:fs'); const readline=require('node:readline');
const mode=${JSON.stringify(mode)}, log=${JSON.stringify(log)};
const rl=readline.createInterface({input:process.stdin});
rl.on('line',line=>{const q=JSON.parse(line); fs.appendFileSync(log,JSON.stringify(q)+'\\n'); if(!q.id)return;
let result;
if(q.method==='server/discover') {
 if(mode==='legacy'){process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32601,message:'old server'}})+'\\n');return;}
 result=mode==='input-required'?{resultType:'input-required'}:{resultType:'complete',supportedVersions:['2026-07-28'],capabilities:{tools:{},resources:{}},_meta:{'io.modelcontextprotocol/serverInfo':{name:'fixture',version:'1'}}};
} else if(q.method==='initialize') result={protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'old fixture',version:'1'}};
else if(q.method==='tools/list') result={tools:[{name:q.params.cursor?'second':'first'}],...(!q.params.cursor?{nextCursor:'page2'}:mode==='cursor-cycle'?{nextCursor:'page2'}:{})};
else if(q.method==='resources/list')result={resources:[]};
else {process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:q.id,error:{code:-32601,message:'unexpected'}})+'\\n');return;}
process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:mode==='wrong-id'?'foreign':q.id,result})+'\\n');
}); rl.on('close',()=>process.exit(0));`)
  return { script, log }
}
async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()) }))
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('fixture address')
  return `http://127.0.0.1:${address.port}/mcp`
}
function json(res: http.ServerResponse, id: unknown, result: unknown, status = 200): void {
  res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  let data = ''; for await (const bytes of req) data += String(bytes)
  return JSON.parse(data) as Record<string, unknown>
}

describe('isolated MCP discovery without business requests', () => {
  it('runs a real modern stdio server, paginates and cleans the exact owned child', async () => {
    const fixture = await stdio('modern')
    const result = await probeMcp({ transport: 'stdio', command: process.execPath, args: [fixture.script] })
    expect(result.check.status).toBe('passed'); expect(result.cleanup.status).toBe('passed')
    expect(result.protocolVersion).toBe('2026-07-28')
    expect(result.inventory).toEqual({ tools: { status: 'passed', count: 2 }, resources: { status: 'empty', count: 0 }, prompts: { status: 'not-applicable', count: null } })
    const methods = (await fs.readFile(fixture.log, 'utf8')).trim().split('\n').map(line => (JSON.parse(line) as { method: string }).method)
    expect(methods).toEqual(['server/discover', 'tools/list', 'tools/list', 'resources/list'])
  })
  it('falls back only from an unrecognized legacy response and never invokes host list commands', async () => {
    const fixture = await stdio('legacy')
    const result = await probeMcp({ transport: 'stdio', command: process.execPath, args: [fixture.script] })
    expect(result.check.status).toBe('passed'); expect(result.protocolVersion).toBe('2025-11-25')
    const methods = await fs.readFile(fixture.log, 'utf8')
    expect(methods).toContain('notifications/initialized'); expect(methods).not.toMatch(/tools\/call|sampling|elicitation|roots\/list/)
  })
  it('rejects input-required immediately rather than losing the pending request until timeout', async () => {
    const fixture = await stdio('input-required')
    const result = await probeMcp({ transport: 'stdio', command: process.execPath, args: [fixture.script] }, { timeoutMs: 900 })
    expect(result.check.reason).toBe('permission-required'); expect(result.cleanup.status).toBe('passed')
  })
  it.each(['wrong-id', 'cursor-cycle'])('retains a typed failure for %s and cleans the child', async mode => {
    const fixture = await stdio(mode)
    const result = await probeMcp({ transport: 'stdio', command: process.execPath, args: [fixture.script] })
    expect(result.check.reason).toBe(mode === 'wrong-id' ? 'correlation-error' : 'protocol-error')
    expect(result.cleanup.status).toBe('passed')
  })
  it('uses modern StreamableHTTP headers and bounded SSE list responses', async () => {
    const methods: string[] = []
    const url = await listen((req, res) => { void (async () => {
      const q = await body(req); methods.push(String(q.method))
      expect(req.headers['mcp-protocol-version']).toBe('2026-07-28'); expect(req.headers['mcp-method']).toBe(q.method)
      if (q.method === 'server/discover') json(res, q.id, { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} } })
      else { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: q.id, result: { resultType: 'complete', tools: [] } })}\r\n\r\n`) }
    })().catch(error => { res.writeHead(500); res.end(String(error)) }) })
    const result = await probeMcp({ transport: 'http', url }, { fetch: fixtureFetch })
    expect(result.check.status).toBe('passed'); expect(methods).toEqual(['server/discover', 'tools/list'])
    expect(result.inventory.tools.status).toBe('empty')
  })
  it.each(['http', 'sse'] as const)('reports a blocked %s connection without exposing the socket error text', async transport => {
    const socketError = Object.assign(new Error('private server and diagnostic text'), {
      syscall: 'connect', code: 'EACCES'
    })
    let requests = 0
    const result = await probeMcp({ transport, url: 'http://[::1]:5455/mcp' }, {
      fetch: async () => {
        requests++
        throw new TypeError('fetch failed', { cause: socketError })
      }
    })
    expect(result.check).toMatchObject({ status: 'failed', reason: 'offline', details: ['connect:EACCES'] })
    expect(requests).toBe(1)
    expect(result.cleanup.status).toBe(transport === 'http' ? 'passed' : 'not-applicable')
  })
  it('keeps non-connection failures on the original diagnostic path', async () => {
    const result = await probeMcp({ transport: 'http', url: 'http://localhost:5455/mcp' }, {
      fetch: async () => {
        throw new TypeError('unrelated failure', { cause: { code: 'EACCES', syscall: 'open' } })
      }
    })
    expect(result.check).toMatchObject({ status: 'failed', reason: 'io-error', details: [] })
  })
  it('does not downgrade a recognized modern HTTP 404 MethodNotFound response', async () => {
    const methods: string[] = []
    const url = await listen((req, res) => { void (async () => {
      const q = await body(req); methods.push(String(q.method))
      if (q.method === 'server/discover') { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: q.id, error: { code: -32601, message: 'modern method not found' } })) }
      else if (q.id) json(res, q.id, { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: {} })
      else { res.writeHead(202); res.end() }
    })() })
    const result = await probeMcp({ transport: 'http', url }, { fetch: fixtureFetch })
    expect(result.check.reason).toBe('protocol-error'); expect(methods).toEqual(['server/discover'])
  })
  it('can downgrade an old HTTP endpoint to legacySSE and releases its stream', async () => {
    const methods: string[] = []; let events: http.ServerResponse | null = null
    const url = await listen((req, res) => { void (async () => {
      if (req.method === 'GET') { events = res; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('event: endpoint\ndata: /messages\n\n'); return }
      const q = await body(req)
      if (req.url === '/mcp') { res.writeHead(405); res.end(); return }
      methods.push(String(q.method)); res.writeHead(202); res.end()
      if (q.id) events?.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: q.id, result: q.method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: { prompts: {} }, serverInfo: {} } : { prompts: [] } })}\n\n`)
    })() })
    const result = await probeMcp({ transport: 'http', url }, { fetch: fixtureFetch })
    expect(result.check.status).toBe('passed'); expect(result.protocolVersion).toBe('2024-11-05')
    expect(methods).toEqual(['initialize', 'notifications/initialized', 'prompts/list']); expect(result.cleanup.status).toBe('passed')
  })
  it('never evaluates wrappers, WS or credential helpers', async () => {
    for (const input of [{ transport: 'stdio' as const, command: 'cmd.exe', args: ['/c', 'server'] }, { transport: 'ws' as const, url: 'wss://fixture.test' }, { transport: 'http' as const, helper: true, url: 'https://fixture.test' }]) {
      const result = await probeMcp(input); expect(result.check.status).toBe('failed')
      expect(['wrapper-unsupported', 'unsupported-transport']).toContain(result.check.reason)
    }
  })
})
