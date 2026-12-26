import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe('site no Coolify', () => {
  const root = mkdtempSync(join(tmpdir(), 'celestia-site-'))
  const volume = join(root, 'volume')
  const dist = join(root, 'dist')
  const bundle = join(root, 'server.mjs')
  let child: ChildProcess
  let base: string
  const request = (path: string, options?: RequestInit) => fetch(base + path, options)

  beforeAll(async () => {
    mkdirSync(join(dist, 'assets'), { recursive: true })
    writeFileSync(join(dist, 'index.html'), 'início')
    writeFileSync(join(dist, 'privacidade.html'), 'política')
    writeFileSync(join(dist, 'assets', 'index-hash.js'), 'versão atual')
    writeFileSync(join(root, 'package.json'), '{}')
    await build({
      entryPoints: ['server/standalone.ts'], bundle: true, platform: 'node',
      format: 'esm', target: 'node22', outfile: bundle,
    })
    child = spawn(process.execPath, [bundle], {
      env: {
        HOST: '127.0.0.1', PORT: '0', DIST_DIR: dist, ASSETS_DIR: volume,
        VITE_SUPABASE_URL: 'https://teste.supabase.co', QUIET_MS: '1000', RATE_MAX: '2',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const [line] = await once(child.stdout!, 'data')
    base = String(line).trim().split(' ').at(-1)!
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  }, 15_000)

  afterAll(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill('SIGKILL')
      await done
    }
    rmSync(root, { recursive: true, force: true })
  })

  it('entrega as duas páginas e restringe a CSP ao projeto Supabase configurado', async () => {
    const home = await request('/')
    const csp = home.headers.get('content-security-policy')
    expect(csp).toContain("connect-src 'self' https://teste.supabase.co wss://teste.supabase.co")
    expect(csp).not.toMatch(/google|\*\.supabase/)
    expect(home.headers.get('x-frame-options')).toBe('DENY')
    expect(await home.text()).toBe('início')
    expect(await (await request('/privacidade?origem=rodape')).text()).toBe('política')
    const head = await request('/privacidade', { method: 'HEAD' })
    expect(head.headers.get('content-length')).toBe(String(Buffer.byteLength('política')))
    expect(await head.text()).toBe('')
    expect((await request('/', { method: 'POST' })).status).toBe(405)
  })

  it('compartilha assets das duas versões e respeita a revalidação HTTP', async () => {
    expect(readFileSync(join(volume, 'index-hash.js'), 'utf8')).toBe('versão atual')
    writeFileSync(join(volume, 'outra-hash.js'), 'outra versão')
    const asset = await request('/assets/outra-hash.js')
    expect(await asset.text()).toBe('outra versão')
    expect(asset.headers.get('cache-control')).toContain('immutable')
    const etag = asset.headers.get('etag')
    const hit = await request('/assets/outra-hash.js', { headers: { 'If-None-Match': 'W/' + etag } })
    expect(hit.status).toBe(304)
  })

  it('limita a leitura ao site e aos arquivos do volume e sobrevive a caminhos inválidos', async () => {
    symlinkSync(join(root, 'package.json'), join(volume, 'link.js'))
    for (const path of ['/package.json', '/..%2fpackage.json', '/assets/..%2Fpackage.json', '/assets/link.js', '/.env']) {
      expect((await request(path)).status, path).toBe(404)
    }
    expect((await request('/%FF')).status).toBe(400)
    expect((await request('/api/offers/%FF')).status).toBe(400)
    expect((await request('/healthz')).status).toBe(200)
  })

  it('usa os mesmos handlers Web com o contrato de erro da API', async () => {
    for (const [path, method, code] of [
      ['/api/places?q=A', 'GET', 400],
      ['/api/offers/invalido?id=off_123', 'GET', 400],
      ['/api/flights/search', 'GET', 405],
      ['/api/flights/search', 'POST', 400],
      ['/api/engine/references', 'PUT', 405],
      ['/api/engine/live', 'PATCH', 405],
      ['/api/engine/status', 'POST', 405],
      ['/api/desconhecida', 'GET', 404],
    ] as const) {
      const result = await request(path, { method })
      expect(result.status, path).toBe(code)
      expect(result.headers.get('cache-control')).toContain('no-store')
      expect(await result.json()).toMatchObject({ error: { code: expect.any(String), message: expect.any(String) } })
    }
    for (const type of ['live', 'references', 'status']) {
      const result = await request('/api/engine/' + type)
      expect(await result.json()).toMatchObject({ enabled: false })
    }
  })

  it('admite até 64 KiB antes de chamar o handler', async () => {
    const body = 'x'.repeat(64 * 1024)
    const post = (payload: string) => request('/api/flights/search', { method: 'POST', body: payload })
    expect((await post(body)).status).toBe(400)
    expect((await post(body + 'x')).status).toBe(413)
  })

  it('soma buscas, ofertas e criação por /64 sem bloquear acompanhamento e cancelamento', async () => {
    const headers = { 'X-Forwarded-For': '203.0.113.1, 2001:db8:1::2' }
    const post = { method: 'POST', headers }
    expect((await request('/api/flights/search', post)).status).toBe(400)
    expect((await request('/api/engine/references', post)).status).toBe(503)
    headers['X-Forwarded-For'] = '203.0.113.2, 2001:db8:1:0:abcd::1'
    const limited = await request('/api/offers/invalid', { headers })
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await request('/api/engine/live', post)).status).toBe(429)
    expect((await request('/api/engine/live', { headers })).status).toBe(200)
    expect((await request('/api/engine/references', { headers, method: 'DELETE' })).status).toBe(503)
    for (let n = 0; n < 12; n++) expect((await request('/api/places', { headers })).status).toBe(400)
    expect((await request('/api/places', { headers })).status).toBe(429)
    headers['X-Forwarded-For'] = '2001:db8:1:1::1'
    expect((await request('/api/offers/invalid', { headers })).status).toBe(400)
  })

  it('avisa o proxy antes de encerrar o processo com código zero no SIGTERM', async () => {
    const done = once(child, 'exit')
    const signal = once(child.stdout!, 'data')
    child.kill('SIGTERM')
    await signal
    expect((await request('/healthz')).status).toBe(503)
    expect((await request('/')).status).toBe(200)
    expect(await done).toEqual([0, null])
  })
})
